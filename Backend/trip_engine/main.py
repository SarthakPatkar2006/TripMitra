from fastapi import FastAPI
from pydantic import BaseModel, Field
from typing import List, Optional, Dict, Tuple, Any
from collections import defaultdict
from datetime import datetime
import math
import os
import json
import hashlib
import asyncio

try:
    import httpx
except ImportError:
    httpx = None

try:
    import redis.asyncio as redis_async
except ImportError:
    redis_async = None

app = FastAPI(title="TripMitra Constraint-Aware Trip Engine")

AVG_SPEED_KMH = 25.0
EARTH_RADIUS_KM = 6371.0
EPS = 1e-9

# Road-matrix infrastructure.
# Uses OSRM Table API when ROAD_MATRIX_ENABLED=true and httpx is installed.
# Redis caches each directed edge. Any provider/cache failure falls back safely.
ROAD_MATRIX_ENABLED = os.getenv("ROAD_MATRIX_ENABLED", "true").lower() == "true"
ROAD_MATRIX_BASE_URL = os.getenv("ROAD_MATRIX_BASE_URL", "https://router.project-osrm.org")
REDIS_URL = os.getenv("REDIS_URL", "")
MATRIX_EDGE_TTL_SECONDS = int(os.getenv("MATRIX_EDGE_TTL_SECONDS", "604800"))
ROAD_MATRIX_TIMEOUT_SECONDS = float(os.getenv("ROAD_MATRIX_TIMEOUT_SECONDS", "20"))

# Objective weights. Keep centralized so experiments are measurable.
W_TRAVEL = 1.00
W_DISTANCE = 0.25
W_BUDGET = 4.00
W_OVERLOAD = 5.00
W_TIME_WINDOW = 8.00
W_BACKTRACK = 0.35
W_UNCOVERED = 3.00


# ============================================================
# 1. DATA MODELS
# ============================================================

class UserPreferences(BaseModel):
    max_budget: float
    interests: List[str] = Field(default_factory=list)


class Attraction(BaseModel):
    name: str
    category: Optional[str] = None
    categories: List[str] = Field(default_factory=list)

    average_cost: float = 0.0
    estimated_duration: int = 60
    rating: float = 0.0

    has_wiki_link: bool = False
    popularity: float = 0.0

    # Optional upstream relevance signal. It never overrides feasibility.
    score: float = 0.0

    formatted: Optional[str] = None
    latitude: float
    longitude: float

    # Optional scheduling constraints. Existing Node payloads remain valid.
    opening_time: Optional[str] = None   # "09:00"
    closing_time: Optional[str] = None   # "18:30"


class LockedActivity(BaseModel):
    activity_id: Optional[str] = None
    name: str

    latitude: Optional[float] = None
    longitude: Optional[float] = None

    average_cost: float = 0.0
    estimated_duration: int = 60

    category: Optional[str] = None
    categories: List[str] = Field(default_factory=list)
    formatted: Optional[str] = None

    opening_time: Optional[str] = None
    closing_time: Optional[str] = None


class ReplanConstraints(BaseModel):
    target_day: Optional[int] = None
    budget_multiplier: float = 1.0
    minimize_travel: bool = False
    max_activities: Optional[int] = None
    pace: Optional[str] = None

    preferred_categories: List[str] = Field(default_factory=list)
    excluded_categories: List[str] = Field(default_factory=list)
    locked_activities: List[LockedActivity] = Field(default_factory=list)


class EngineRequest(BaseModel):
    preferences: UserPreferences
    attractions: List[Attraction]

    # Actual trip origin. For Nashik -> Pune, send Nashik coordinates.
    start_latitude: float
    start_longitude: float

    total_days: int
    daily_time_limit: int

    # Optional clock window. Backward compatible with existing payload.
    day_start_time: str = "09:00"
    day_end_time: Optional[str] = None

    constraints: Optional[ReplanConstraints] = None


# ============================================================
# 2. BASIC HELPERS
# ============================================================

def clamp(value: float, low: float, high: float) -> float:
    return max(low, min(value, high))


def calculate_distance(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    lat1_rad = math.radians(lat1)
    lon1_rad = math.radians(lon1)
    lat2_rad = math.radians(lat2)
    lon2_rad = math.radians(lon2)

    dlon = lon2_rad - lon1_rad
    dlat = lat2_rad - lat1_rad

    a = (
        math.sin(dlat / 2) ** 2
        + math.cos(lat1_rad)
        * math.cos(lat2_rad)
        * math.sin(dlon / 2) ** 2
    )
    c = 2 * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1 - a)))
    return EARTH_RADIUS_KM * c


def travel_minutes_from_km(distance_km: float) -> float:
    return (distance_km / max(AVG_SPEED_KMH, EPS)) * 60.0


def parse_hhmm(value: Optional[str]) -> Optional[int]:
    if not value:
        return None
    try:
        parsed = datetime.strptime(value.strip(), "%H:%M")
        return parsed.hour * 60 + parsed.minute
    except ValueError:
        return None


def minutes_to_hhmm(value: float) -> str:
    value = max(0, int(round(value)))
    return f"{(value // 60) % 24:02d}:{value % 60:02d}"


def normalize_category(value: Optional[str]) -> str:
    if not value:
        return ""
    return value.lower().strip().replace("_", " ")


def attraction_matches_categories(attraction: Attraction, categories: List[str]) -> bool:
    if not categories:
        return False

    targets = {normalize_category(c) for c in categories if normalize_category(c)}
    candidates = {normalize_category(attraction.category)}
    candidates.update(normalize_category(c) for c in attraction.categories)
    candidates.discard("")

    return any(
        target == candidate or target in candidate or candidate in target
        for target in targets
        for candidate in candidates
    )


def get_effective_daily_limit(base_limit: int, constraints: Optional[ReplanConstraints]) -> int:
    if not constraints or not constraints.pace:
        return base_limit

    pace = constraints.pace.lower().strip()
    if pace == "relaxed":
        return min(base_limit, 300)
    if pace == "packed":
        return max(base_limit, 600)
    return base_limit


def get_effective_budget(max_budget: float, constraints: Optional[ReplanConstraints]) -> float:
    if not constraints:
        return max_budget
    return max_budget * clamp(constraints.budget_multiplier, 0.1, 2.0)


def attraction_to_dict(attr: Attraction) -> Dict[str, Any]:
    return {
        "name": attr.name,
        "latitude": attr.latitude,
        "longitude": attr.longitude,
        "average_cost": attr.average_cost,
        "estimated_duration": attr.estimated_duration,
        "rating": attr.rating,
        "score": attr.score,
        "category": attr.category,
        "categories": attr.categories,
        "formatted": attr.formatted,
        "popularity": attr.popularity,
        "has_wiki_link": attr.has_wiki_link,
        "opening_time": attr.opening_time,
        "closing_time": attr.closing_time,
        "locked": False,
    }


def locked_activity_to_dict(activity: LockedActivity) -> Dict[str, Any]:
    return {
        "activity_id": activity.activity_id,
        "name": activity.name,
        "latitude": activity.latitude,
        "longitude": activity.longitude,
        "average_cost": activity.average_cost,
        "estimated_duration": activity.estimated_duration,
        "rating": 0.0,
        "score": 0.0,
        "category": activity.category,
        "categories": activity.categories,
        "formatted": activity.formatted,
        "popularity": 0.0,
        "has_wiki_link": False,
        "opening_time": activity.opening_time,
        "closing_time": activity.closing_time,
        "locked": True,
    }


# ============================================================
# 3. TRAVEL MATRIX
# ============================================================

def _edge_cache_key(
    lat1: float, lon1: float, lat2: float, lon2: float
) -> str:
    # Directed edge: A->B can differ from B->A on road networks.
    raw = f"{lat1:.5f},{lon1:.5f}->{lat2:.5f},{lon2:.5f}"
    digest = hashlib.sha1(raw.encode("utf-8")).hexdigest()
    return f"tripmitra:matrix:v1:driving:{digest}"


async def _get_redis_client():
    if not REDIS_URL or redis_async is None:
        return None
    try:
        client = redis_async.from_url(
            REDIS_URL,
            encoding="utf-8",
            decode_responses=True,
        )
        await client.ping()
        return client
    except Exception:
        return None


async def _read_cached_edges(
    client,
    points: List[Tuple[float, float]],
) -> Dict[Tuple[int, int], Tuple[float, float]]:
    if client is None:
        return {}

    keys = []
    pairs = []
    for i in range(len(points)):
        for j in range(len(points)):
            if i == j:
                continue
            lat1, lon1 = points[i]
            lat2, lon2 = points[j]
            keys.append(_edge_cache_key(lat1, lon1, lat2, lon2))
            pairs.append((i, j))

    try:
        values = await client.mget(keys)
    except Exception:
        return {}

    result = {}
    for pair, value in zip(pairs, values):
        if not value:
            continue
        try:
            payload = json.loads(value)
            result[pair] = (
                float(payload["distance_km"]),
                float(payload["duration_min"]),
            )
        except (ValueError, TypeError, KeyError, json.JSONDecodeError):
            continue
    return result


async def _cache_edges(
    client,
    points: List[Tuple[float, float]],
    edges: Dict[Tuple[int, int], Tuple[float, float]],
) -> None:
    if client is None or not edges:
        return

    try:
        pipe = client.pipeline(transaction=False)
        for (i, j), (distance_km, duration_min) in edges.items():
            lat1, lon1 = points[i]
            lat2, lon2 = points[j]
            key = _edge_cache_key(lat1, lon1, lat2, lon2)
            value = json.dumps({
                "distance_km": round(distance_km, 6),
                "duration_min": round(duration_min, 6),
            })
            pipe.set(key, value, ex=MATRIX_EDGE_TTL_SECONDS)
        await pipe.execute()
    except Exception:
        return


async def _fetch_osrm_full_matrix(
    points: List[Tuple[float, float]],
) -> Optional[Tuple[List[List[float]], List[List[float]]]]:
    """
    One OSRM Table request for all origin/POI pairs.
    Returns road distance km + road duration minutes.

    Public OSRM is appropriate for development/testing, not production SLA.
    Set ROAD_MATRIX_BASE_URL to your own compatible routing service in production.
    """
    if not ROAD_MATRIX_ENABLED or httpx is None or len(points) < 2:
        return None

    # OSRM coordinate order is longitude,latitude.
    coordinates = ";".join(f"{lon:.6f},{lat:.6f}" for lat, lon in points)
    url = f"{ROAD_MATRIX_BASE_URL.rstrip('/')}/table/v1/driving/{coordinates}"

    try:
        async with httpx.AsyncClient(timeout=ROAD_MATRIX_TIMEOUT_SECONDS) as client:
            response = await client.get(
                url,
                params={"annotations": "distance,duration"},
            )
            response.raise_for_status()
            data = response.json()

        durations = data.get("durations")
        distances = data.get("distances")
        n = len(points)

        if (
            not isinstance(durations, list)
            or not isinstance(distances, list)
            or len(durations) != n
            or len(distances) != n
        ):
            return None

        distance_matrix = [[0.0] * n for _ in range(n)]
        time_matrix = [[0.0] * n for _ in range(n)]

        for i in range(n):
            for j in range(n):
                if i == j:
                    continue
                d = distances[i][j]
                t = durations[i][j]
                if d is None or t is None:
                    return None
                distance_matrix[i][j] = float(d) / 1000.0
                time_matrix[i][j] = float(t) / 60.0

        return distance_matrix, time_matrix
    except Exception:
        return None


def _build_haversine_matrix(
    points: List[Tuple[float, float]],
) -> Tuple[List[List[float]], List[List[float]]]:
    n = len(points)
    distance_matrix = [[0.0] * n for _ in range(n)]
    time_matrix = [[0.0] * n for _ in range(n)]

    for i in range(n):
        for j in range(i + 1, n):
            d = calculate_distance(
                points[i][0], points[i][1],
                points[j][0], points[j][1],
            )
            t = travel_minutes_from_km(d)
            distance_matrix[i][j] = distance_matrix[j][i] = d
            time_matrix[i][j] = time_matrix[j][i] = t

    return distance_matrix, time_matrix


async def build_travel_matrix(
    attractions: List[Attraction],
    start_latitude: float,
    start_longitude: float,
) -> Tuple[List[List[float]], List[List[float]], Dict[str, Any]]:
    """
    Matrix strategy:
      1. Redis directed-edge cache
      2. OSRM road-time/road-distance matrix
      3. Haversine + average-speed fallback

    Index 0 = actual trip origin.
    Index i+1 = attractions[i].
    """
    points = [(start_latitude, start_longitude)] + [
        (a.latitude, a.longitude) for a in attractions
    ]
    n = len(points)

    redis_client = await _get_redis_client()
    cached = await _read_cached_edges(redis_client, points)

    required_edges = n * (n - 1)
    if required_edges > 0 and len(cached) == required_edges:
        distance_matrix = [[0.0] * n for _ in range(n)]
        time_matrix = [[0.0] * n for _ in range(n)]

        for (i, j), (distance_km, duration_min) in cached.items():
            distance_matrix[i][j] = distance_km
            time_matrix[i][j] = duration_min

        if redis_client is not None:
            await redis_client.aclose()

        return distance_matrix, time_matrix, {
            "source": "redis_road_edges",
            "cacheHitEdges": len(cached),
            "requiredEdges": required_edges,
        }

    road = await _fetch_osrm_full_matrix(points)

    if road is not None:
        distance_matrix, time_matrix = road

        edges = {}
        for i in range(n):
            for j in range(n):
                if i != j:
                    edges[(i, j)] = (
                        distance_matrix[i][j],
                        time_matrix[i][j],
                    )

        await _cache_edges(redis_client, points, edges)

        if redis_client is not None:
            await redis_client.aclose()

        return distance_matrix, time_matrix, {
            "source": "osrm_road_matrix",
            "cacheHitEdges": len(cached),
            "requiredEdges": required_edges,
            "cachedAfterFetch": bool(redis_client),
        }

    if redis_client is not None:
        await redis_client.aclose()

    distance_matrix, time_matrix = _build_haversine_matrix(points)
    return distance_matrix, time_matrix, {
        "source": "haversine_fallback",
        "cacheHitEdges": len(cached),
        "requiredEdges": required_edges,
    }


# ============================================================
# 4. CAPACITY-AWARE MULTI-DAY PARTITIONING
# ============================================================

def initial_seed_indices(
    attractions: List[Attraction],
    total_days: int,
    start_latitude: float,
    start_longitude: float,
) -> List[int]:
    """
    Deterministic farthest-point seeding.
    Better than arbitrary K-means initialization and keeps clusters spread out.
    """
    if not attractions:
        return []

    first = min(
        range(len(attractions)),
        key=lambda i: calculate_distance(
            start_latitude, start_longitude,
            attractions[i].latitude, attractions[i].longitude,
        )
    )
    seeds = [first]

    while len(seeds) < min(total_days, len(attractions)):
        candidate = max(
            (i for i in range(len(attractions)) if i not in seeds),
            key=lambda i: min(
                calculate_distance(
                    attractions[i].latitude, attractions[i].longitude,
                    attractions[s].latitude, attractions[s].longitude,
                )
                for s in seeds
            )
        )
        seeds.append(candidate)

    return seeds


def capacity_aware_partition(
    attractions: List[Attraction],
    total_days: int,
    daily_limit: int,
    start_latitude: float,
    start_longitude: float,
) -> List[List[int]]:
    """
    Greedy capacitated geographic partition.

    Unlike plain K-means, assignment cost includes:
    - geographic distance to day centroid
    - projected daily duration overload
    - mild load-balance penalty

    Returns attraction indices.
    """
    k = max(1, total_days)
    clusters: List[List[int]] = [[] for _ in range(k)]
    loads = [0.0] * k

    seeds = initial_seed_indices(
        attractions, k, start_latitude, start_longitude
    )

    for day, idx in enumerate(seeds):
        clusters[day].append(idx)
        loads[day] += attractions[idx].estimated_duration

    assigned = set(seeds)

    def centroid(day: int) -> Tuple[float, float]:
        if not clusters[day]:
            return start_latitude, start_longitude
        return (
            sum(attractions[i].latitude for i in clusters[day]) / len(clusters[day]),
            sum(attractions[i].longitude for i in clusters[day]) / len(clusters[day]),
        )

    # Harder/longer POIs first reduces late capacity failures.
    remaining = sorted(
        (i for i in range(len(attractions)) if i not in assigned),
        key=lambda i: (
            attractions[i].estimated_duration,
            attractions[i].score,
        ),
        reverse=True,
    )

    for idx in remaining:
        a = attractions[idx]
        best_day = 0
        best_cost = float("inf")

        for day in range(k):
            c_lat, c_lon = centroid(day)
            geo = calculate_distance(a.latitude, a.longitude, c_lat, c_lon)

            projected = loads[day] + a.estimated_duration
            overload = max(0.0, projected - daily_limit)
            balance = loads[day] / max(daily_limit, 1)

            assignment_cost = geo + 0.08 * overload + 1.5 * balance

            if assignment_cost < best_cost:
                best_cost = assignment_cost
                best_day = day

        clusters[best_day].append(idx)
        loads[best_day] += a.estimated_duration

    return clusters


# ============================================================
# 5. ROUTE CONSTRUCTION + 2-OPT
# ============================================================

def route_distance(
    route: List[int],
    distance_matrix: List[List[float]],
    start_node: int = 0,
) -> float:
    if not route:
        return 0.0

    total = distance_matrix[start_node][route[0] + 1]
    for a, b in zip(route, route[1:]):
        total += distance_matrix[a + 1][b + 1]
    return total


def nearest_neighbor_route(
    cluster: List[int],
    time_matrix: List[List[float]],
    start_node: int = 0,
) -> List[int]:
    if not cluster:
        return []

    unvisited = set(cluster)
    route: List[int] = []
    current_node = start_node

    while unvisited:
        nxt = min(
            unvisited,
            key=lambda idx: time_matrix[current_node][idx + 1]
        )
        route.append(nxt)
        unvisited.remove(nxt)
        current_node = nxt + 1

    return route


def two_opt(
    route: List[int],
    distance_matrix: List[List[float]],
    start_node: int = 0,
    max_passes: int = 30,
) -> List[int]:
    """
    Local search for an open path. Reverses route segments whenever distance improves.
    """
    best = route[:]
    best_cost = route_distance(best, distance_matrix, start_node)

    for _ in range(max_passes):
        improved = False

        for i in range(len(best) - 1):
            for j in range(i + 1, len(best)):
                candidate = best[:i] + list(reversed(best[i:j + 1])) + best[j + 1:]
                cost = route_distance(candidate, distance_matrix, start_node)

                if cost + EPS < best_cost:
                    best = candidate
                    best_cost = cost
                    improved = True

        if not improved:
            break

    return best


# ============================================================
# 6. SCHEDULE SIMULATION / TIME WINDOWS
# ============================================================

def simulate_route(
    route: List[int],
    attractions: List[Attraction],
    distance_matrix: List[List[float]],
    time_matrix: List[List[float]],
    day_start_minute: int,
    daily_limit: int,
    day_end_minute: Optional[int],
    start_node: int = 0,
) -> Dict[str, Any]:
    current_time = float(day_start_minute)
    current_node = start_node

    timeline = []
    total_distance = 0.0
    total_travel = 0.0
    time_window_violation = 0.0

    for idx in route:
        node = idx + 1
        attraction = attractions[idx]

        leg_distance = distance_matrix[current_node][node]
        leg_travel = time_matrix[current_node][node]

        arrival = current_time + leg_travel
        opening = parse_hhmm(attraction.opening_time)
        closing = parse_hhmm(attraction.closing_time)

        wait = 0.0
        if opening is not None and arrival < opening:
            wait = opening - arrival

        visit_start = arrival + wait
        departure = visit_start + attraction.estimated_duration

        violation = 0.0
        if closing is not None and departure > closing:
            violation += departure - closing

        if day_end_minute is not None and departure > day_end_minute:
            violation += departure - day_end_minute

        timeline.append({
            **attraction_to_dict(attraction),
            "distanceFromPreviousKm": round(leg_distance, 2),
            "travelTimeFromPreviousMinutes": round(leg_travel, 2),
            "arrivalTime": minutes_to_hhmm(arrival),
            "waitMinutes": round(wait, 2),
            "startTime": minutes_to_hhmm(visit_start),
            "endTime": minutes_to_hhmm(departure),
            "timeWindowViolationMinutes": round(violation, 2),
        })

        total_distance += leg_distance
        total_travel += leg_travel
        time_window_violation += violation
        current_time = departure
        current_node = node

    elapsed = current_time - day_start_minute
    overload = max(0.0, elapsed - daily_limit)

    return {
        "timeline": timeline,
        "totalDistanceKm": total_distance,
        "totalTravelMinutes": total_travel,
        "elapsedMinutes": elapsed,
        "overloadMinutes": overload,
        "timeWindowViolationMinutes": time_window_violation,
    }


# ============================================================
# 7. OBJECTIVE FUNCTION
# ============================================================

def backtracking_penalty(
    route: List[int],
    attractions: List[Attraction],
) -> float:
    """
    Penalizes sharp reversals using successive displacement vectors.
    0 means no detected reversal; larger means more zig-zag/backtracking.
    """
    if len(route) < 3:
        return 0.0

    penalty = 0.0

    for a_idx, b_idx, c_idx in zip(route, route[1:], route[2:]):
        a, b, c = attractions[a_idx], attractions[b_idx], attractions[c_idx]

        v1 = (b.latitude - a.latitude, b.longitude - a.longitude)
        v2 = (c.latitude - b.latitude, c.longitude - b.longitude)

        n1 = math.hypot(v1[0], v1[1])
        n2 = math.hypot(v2[0], v2[1])

        if n1 <= EPS or n2 <= EPS:
            continue

        cosine = clamp(
            (v1[0] * v2[0] + v1[1] * v2[1]) / (n1 * n2),
            -1.0, 1.0,
        )

        # Negative cosine indicates reversal.
        if cosine < 0:
            penalty += -cosine

    return penalty


def evaluate_solution(
    day_routes: List[List[int]],
    attractions: List[Attraction],
    distance_matrix: List[List[float]],
    time_matrix: List[List[float]],
    day_start_minute: int,
    daily_limit: int,
    day_end_minute: Optional[int],
    budget: float,
) -> Dict[str, Any]:
    total_distance = 0.0
    total_travel = 0.0
    total_overload = 0.0
    total_window_violation = 0.0
    total_backtracking = 0.0

    covered = {idx for route in day_routes for idx in route}
    total_cost = sum(attractions[idx].average_cost for idx in covered)

    simulations = []

    for route in day_routes:
        sim = simulate_route(
            route,
            attractions,
            distance_matrix,
            time_matrix,
            day_start_minute,
            daily_limit,
            day_end_minute,
        )
        simulations.append(sim)

        total_distance += sim["totalDistanceKm"]
        total_travel += sim["totalTravelMinutes"]
        total_overload += sim["overloadMinutes"]
        total_window_violation += sim["timeWindowViolationMinutes"]
        total_backtracking += backtracking_penalty(route, attractions)

    budget_violation = max(0.0, total_cost - budget)
    uncovered = max(0, len(attractions) - len(covered))

    objective = (
        W_TRAVEL * total_travel
        + W_DISTANCE * total_distance
        + W_BUDGET * budget_violation
        + W_OVERLOAD * total_overload
        + W_TIME_WINDOW * total_window_violation
        + W_BACKTRACK * total_backtracking
        + W_UNCOVERED * uncovered
    )

    return {
        "objective": objective,
        "totalDistanceKm": total_distance,
        "totalTravelMinutes": total_travel,
        "totalOverloadMinutes": total_overload,
        "totalTimeWindowViolationMinutes": total_window_violation,
        "totalBacktrackingPenalty": total_backtracking,
        "totalCost": total_cost,
        "budgetViolation": budget_violation,
        "coveredCount": len(covered),
        "uncoveredCount": uncovered,
        "simulations": simulations,
    }


# ============================================================
# 8. CROSS-DAY LOCAL SEARCH
# ============================================================

def optimize_cross_day(
    day_routes: List[List[int]],
    attractions: List[Attraction],
    distance_matrix: List[List[float]],
    time_matrix: List[List[float]],
    day_start_minute: int,
    daily_limit: int,
    day_end_minute: Optional[int],
    budget: float,
    max_passes: int = 8,
) -> Tuple[List[List[int]], Dict[str, Any]]:
    """
    Variable-neighborhood local search:
    - relocate one POI between days
    - swap one POI across days

    Every accepted move must improve the global objective.
    """
    best_routes = [r[:] for r in day_routes]
    best_eval = evaluate_solution(
        best_routes, attractions, distance_matrix, time_matrix,
        day_start_minute, daily_limit, day_end_minute, budget,
    )

    for _ in range(max_passes):
        improved = False

        # ---------- Relocate ----------
        for src in range(len(best_routes)):
            for dst in range(len(best_routes)):
                if src == dst:
                    continue

                for pos in range(len(best_routes[src])):
                    moved = best_routes[src][pos]

                    for insert_at in range(len(best_routes[dst]) + 1):
                        candidate = [r[:] for r in best_routes]
                        candidate[src].pop(pos)
                        candidate[dst].insert(insert_at, moved)

                        # Re-optimize each affected day's order.
                        candidate[src] = two_opt(
                            candidate[src], distance_matrix
                        )
                        candidate[dst] = two_opt(
                            candidate[dst], distance_matrix
                        )

                        ev = evaluate_solution(
                            candidate, attractions, distance_matrix, time_matrix,
                            day_start_minute, daily_limit, day_end_minute, budget,
                        )

                        if ev["objective"] + EPS < best_eval["objective"]:
                            best_routes = candidate
                            best_eval = ev
                            improved = True
                            break
                    if improved:
                        break
                if improved:
                    break
            if improved:
                break

        if improved:
            continue

        # ---------- Swap ----------
        for d1 in range(len(best_routes)):
            for d2 in range(d1 + 1, len(best_routes)):
                for i in range(len(best_routes[d1])):
                    for j in range(len(best_routes[d2])):
                        candidate = [r[:] for r in best_routes]
                        candidate[d1][i], candidate[d2][j] = (
                            candidate[d2][j], candidate[d1][i]
                        )

                        candidate[d1] = two_opt(candidate[d1], distance_matrix)
                        candidate[d2] = two_opt(candidate[d2], distance_matrix)

                        ev = evaluate_solution(
                            candidate, attractions, distance_matrix, time_matrix,
                            day_start_minute, daily_limit, day_end_minute, budget,
                        )

                        if ev["objective"] + EPS < best_eval["objective"]:
                            best_routes = candidate
                            best_eval = ev
                            improved = True
                            break
                    if improved:
                        break
                if improved:
                    break
            if improved:
                break

        if not improved:
            break

    return best_routes, best_eval


# ============================================================
# 9. LOCKED ACTIVITY SUPPORT
# ============================================================

def locked_prefix_for_day(
    day_number: int,
    constraints: Optional[ReplanConstraints],
) -> List[Dict[str, Any]]:
    if (
        not constraints
        or constraints.target_day != day_number
        or not constraints.locked_activities
    ):
        return []

    return [
        locked_activity_to_dict(activity)
        for activity in constraints.locked_activities
    ]


# ============================================================
# 10. ENDPOINTS
# ============================================================

@app.get("/")
async def root():
    return {
        "message": "TripMitra Constraint-Aware Optimization Engine is running!"
    }


@app.post("/generate-plan")
async def generate_plan(payload: EngineRequest):
    constraints = payload.constraints

    total_days = max(1, payload.total_days)
    effective_daily_limit = get_effective_daily_limit(
        payload.daily_time_limit, constraints
    )
    effective_budget = get_effective_budget(
        payload.preferences.max_budget, constraints
    )

    day_start_minute = parse_hhmm(payload.day_start_time)
    if day_start_minute is None:
        day_start_minute = 9 * 60

    explicit_day_end = parse_hhmm(payload.day_end_time)
    derived_day_end = day_start_minute + effective_daily_limit
    day_end_minute = (
        min(explicit_day_end, derived_day_end)
        if explicit_day_end is not None
        else derived_day_end
    )

    # --------------------------------------------------------
    # A. FEASIBILITY FILTERING
    # --------------------------------------------------------
    feasible = [
        a for a in payload.attractions
        if 0 < a.estimated_duration <= effective_daily_limit
        and -90 <= a.latitude <= 90
        and -180 <= a.longitude <= 180
    ]

    if constraints and constraints.excluded_categories:
        feasible = [
            a for a in feasible
            if not attraction_matches_categories(
                a, constraints.excluded_categories
            )
        ]

    trip_type = (
        payload.preferences.interests[0]
        if payload.preferences.interests
        else None
    )

    if not feasible:
        return {
            "tripSummary": {
                "totalDays": total_days,
                "attractionsCovered": 0,
                "totalEstimatedCost": 0,
                "tripType": trip_type,
                "replanned": constraints is not None,
            },
            "optimization": {
                "algorithm": "constraint-aware-multi-day-local-search",
                "objective": 0,
            },
            "days": [
                {"dayNumber": day, "route": []}
                for day in range(1, total_days + 1)
            ],
        }

    # --------------------------------------------------------
    # B. MATRIX CONSTRUCTION
    # --------------------------------------------------------
    distance_matrix, time_matrix, matrix_diagnostics = await build_travel_matrix(
        feasible,
        payload.start_latitude,
        payload.start_longitude,
    )

    # --------------------------------------------------------
    # C. CAPACITY-AWARE DAY PARTITION
    # --------------------------------------------------------
    clusters = capacity_aware_partition(
        feasible,
        total_days,
        effective_daily_limit,
        payload.start_latitude,
        payload.start_longitude,
    )

    # --------------------------------------------------------
    # D. ORIGIN-AWARE INITIAL ROUTES + 2-OPT
    # --------------------------------------------------------
    initial_routes: List[List[int]] = []

    for cluster in clusters:
        seed_route = nearest_neighbor_route(
            cluster,
            time_matrix,
            start_node=0,
        )
        improved_route = two_opt(
            seed_route,
            distance_matrix,
            start_node=0,
        )
        initial_routes.append(improved_route)

    baseline_eval = evaluate_solution(
        initial_routes,
        feasible,
        distance_matrix,
        time_matrix,
        day_start_minute,
        effective_daily_limit,
        day_end_minute,
        effective_budget,
    )

    # --------------------------------------------------------
    # E. CROSS-DAY RELOCATE/SWAP LOCAL SEARCH
    # --------------------------------------------------------
    optimized_routes, optimized_eval = optimize_cross_day(
        initial_routes,
        feasible,
        distance_matrix,
        time_matrix,
        day_start_minute,
        effective_daily_limit,
        day_end_minute,
        effective_budget,
    )

    # --------------------------------------------------------
    # F. OPTIONAL TARGET-DAY MAX-ACTIVITY CONSTRAINT
    # --------------------------------------------------------
    if (
        constraints
        and constraints.target_day is not None
        and constraints.max_activities is not None
        and 1 <= constraints.target_day <= len(optimized_routes)
    ):
        target_idx = constraints.target_day - 1
        optimized_routes[target_idx] = optimized_routes[target_idx][
            :max(0, constraints.max_activities)
        ]

        optimized_eval = evaluate_solution(
            optimized_routes,
            feasible,
            distance_matrix,
            time_matrix,
            day_start_minute,
            effective_daily_limit,
            day_end_minute,
            effective_budget,
        )

    # --------------------------------------------------------
    # G. FINAL STRUCTURED TIMELINE
    # --------------------------------------------------------
    itinerary = []

    for day_index, route in enumerate(optimized_routes):
        day_number = day_index + 1

        sim = simulate_route(
            route,
            feasible,
            distance_matrix,
            time_matrix,
            day_start_minute,
            effective_daily_limit,
            day_end_minute,
        )

        locked_prefix = locked_prefix_for_day(day_number, constraints)

        itinerary.append({
            "dayNumber": day_number,
            "route": locked_prefix + sim["timeline"],
            "metrics": {
                "distanceKm": round(sim["totalDistanceKm"], 2),
                "travelMinutes": round(sim["totalTravelMinutes"], 2),
                "elapsedMinutes": round(sim["elapsedMinutes"], 2),
                "overloadMinutes": round(sim["overloadMinutes"], 2),
                "timeWindowViolationMinutes": round(
                    sim["timeWindowViolationMinutes"], 2
                ),
            },
        })

    baseline_objective = baseline_eval["objective"]
    optimized_objective = optimized_eval["objective"]

    improvement_percent = (
        ((baseline_objective - optimized_objective) / baseline_objective) * 100
        if baseline_objective > EPS
        else 0.0
    )

    return {
        "tripSummary": {
            "totalDays": total_days,
            "attractionsCovered": optimized_eval["coveredCount"],
            "totalEstimatedCost": round(optimized_eval["totalCost"], 2),
            "tripType": trip_type,
            "replanned": constraints is not None,
            "targetDay": constraints.target_day if constraints else None,
            "effectiveBudget": round(effective_budget, 2),
            "effectiveDailyTimeLimit": effective_daily_limit,
            "originAware": True,
        },
        "optimization": {
            "matrix": matrix_diagnostics,
            "algorithm": (
                "origin-aware-road-matrix"
                "+redis-directed-edge-cache"
                "+capacity-aware-partition"
                "+nearest-neighbor"
                "+2-opt"
                "+time-window-simulation"
                "+cross-day-relocate-swap"
            ),
            "baselineObjective": round(baseline_objective, 3),
            "optimizedObjective": round(optimized_objective, 3),
            "objectiveImprovementPercent": round(improvement_percent, 2),
            "totalDistanceKm": round(optimized_eval["totalDistanceKm"], 2),
            "totalTravelMinutes": round(optimized_eval["totalTravelMinutes"], 2),
            "budgetViolation": round(optimized_eval["budgetViolation"], 2),
            "overloadMinutes": round(optimized_eval["totalOverloadMinutes"], 2),
            "timeWindowViolationMinutes": round(
                optimized_eval["totalTimeWindowViolationMinutes"], 2
            ),
            "backtrackingPenalty": round(
                optimized_eval["totalBacktrackingPenalty"], 3
            ),
            "uncoveredCount": optimized_eval["uncoveredCount"],
            "objectiveWeights": {
                "travel": W_TRAVEL,
                "distance": W_DISTANCE,
                "budgetViolation": W_BUDGET,
                "dailyOverload": W_OVERLOAD,
                "timeWindowViolation": W_TIME_WINDOW,
                "backtracking": W_BACKTRACK,
                "uncovered": W_UNCOVERED,
            },
        },
        "days": itinerary,
    }
