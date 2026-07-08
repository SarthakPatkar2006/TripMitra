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

ROAD_MATRIX_ENABLED = os.getenv("ROAD_MATRIX_ENABLED", "true").lower() == "true"
ROAD_MATRIX_BASE_URL = os.getenv("ROAD_MATRIX_BASE_URL", "https://router.project-osrm.org")
REDIS_URL = os.getenv("REDIS_URL", "")
MATRIX_EDGE_TTL_SECONDS = int(os.getenv("MATRIX_EDGE_TTL_SECONDS", "604800"))
ROAD_MATRIX_TIMEOUT_SECONDS = float(os.getenv("ROAD_MATRIX_TIMEOUT_SECONDS", "20"))

W_TRAVEL = 1.00
W_DISTANCE = 0.25
W_BUDGET = 4.00
W_OVERLOAD = 5.00
W_TIME_WINDOW = 8.00
W_BACKTRACK = 0.35
W_UNCOVERED = 3.00
W_PREFERRED = 2.00

MINIMIZE_TRAVEL_MULTIPLIER = 1.5  # applied to travel_weight when constraints.minimize_travel is set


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

    score: float = 0.0

    formatted: Optional[str] = None
    latitude: float
    longitude: float

    opening_time: Optional[str] = None
    closing_time: Optional[str] = None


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

    # Exact 0-based slot within the target day's route. When omitted,
    # locked activities are placed in the order they were sent, starting at 0.
    position: Optional[int] = None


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

    start_latitude: float
    start_longitude: float

    total_days: int
    daily_time_limit: int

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


def get_effective_travel_weight(constraints: Optional[ReplanConstraints]) -> float:
    if constraints and constraints.minimize_travel:
        return W_TRAVEL * MINIMIZE_TRAVEL_MULTIPLIER
    return W_TRAVEL


def normalized_budget_violation(total_cost: float, budget: float) -> float:
    """
    Expresses budget overrun as a percentage of budget rather than a raw
    currency amount, so it's comparable in scale to the other (dimensionless)
    penalty terms in the objective.
    """
    if budget <= EPS:
        return total_cost

    return (max(0.0, total_cost - budget) / budget) * 100.0


def attraction_to_dict(attr: Attraction, locked: bool = False) -> Dict[str, Any]:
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
        "locked": locked,
    }


def locked_activity_to_pseudo_attraction(
    activity: LockedActivity,
    fallback_latitude: float,
    fallback_longitude: float,
) -> Attraction:
    return Attraction(
        name=activity.name,
        category=activity.category,
        categories=activity.categories,
        average_cost=activity.average_cost,
        estimated_duration=max(1, activity.estimated_duration),
        rating=0.0,
        has_wiki_link=False,
        popularity=0.0,
        score=0.0,
        formatted=activity.formatted,
        latitude=(
            activity.latitude
            if activity.latitude is not None
            else fallback_latitude
        ),
        longitude=(
            activity.longitude
            if activity.longitude is not None
            else fallback_longitude
        ),
        opening_time=activity.opening_time,
        closing_time=activity.closing_time,
    )


# ============================================================
# 3. TRAVEL MATRIX
# ============================================================

def _edge_cache_key(lat1: float, lon1: float, lat2: float, lon2: float) -> str:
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
    if not ROAD_MATRIX_ENABLED or httpx is None or len(points) < 2:
        return None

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
#    (LOCK-AWARE, ORIGIN/UNANCHORED STARTS)
# ============================================================
def route_distance(
    route: List[int],
    distance_matrix: List[List[float]],
    start_node: int = 0,
) -> float:
    """
    Calculate route distance.

    Anchored day:
      include distance from external start node
      to the first POI.

    Unanchored day:
      route already starts from its selected
      medoid-like POI, so only count POI-to-POI edges.
    """
    if not route:
        return 0.0

    total = 0.0

    if start_node != -1:
        total += distance_matrix[
            start_node
        ][route[0] + 1]

    for i in range(
        len(route) - 1
    ):
        from_node = route[i] + 1

        to_node = route[i + 1] + 1

        total += distance_matrix[
            from_node
        ][to_node]

    return total

def nearest_neighbor_route(
    poi_indices: List[int],
    distance_matrix: List[List[float]],
    start_node: int = 0,
) -> List[int]:
    """
    Build an initial route using nearest-neighbor.

    Anchored day:
      start from external matrix node, e.g. trip origin.

    Unanchored day:
      choose a medoid-like POI from the day's cluster,
      then continue with nearest-neighbor.
    """
    if not poi_indices:
        return []

    unvisited = set(poi_indices)
    route: List[int] = []

    if start_node == -1:
        first_poi = choose_cluster_start(
            poi_indices,
            distance_matrix,
        )

        if first_poi is None:
            return []

        route.append(first_poi)
        unvisited.remove(first_poi)

        current_node = first_poi + 1

    else:
        current_node = start_node

    while unvisited:
        next_poi = min(
            unvisited,
            key=lambda poi_idx:
                distance_matrix[
                    current_node
                ][poi_idx + 1],
        )

        route.append(next_poi)
        unvisited.remove(next_poi)

        current_node = next_poi + 1

    return route

def enforce_fixed_positions(
    route: List[int],
    fixed_positions: Optional[Dict[int, int]] = None,
) -> List[int]:
    """
    Enforce exact route positions for locked activities.
    Locked positions are clamped to valid route bounds. If multiple
    locked activities request the same position, they are placed
    deterministically by (position, attraction index).
    """
    if not route or not fixed_positions:
        return route[:]

    route_set = set(route)

    active_fixed = {
        idx: int(position)
        for idx, position in fixed_positions.items()
        if idx in route_set
    }

    if not active_fixed:
        return route[:]

    locked_set = set(active_fixed.keys())
    free_items = [idx for idx in route if idx not in locked_set]
    final_length = len(route)

    normalized_fixed = sorted(
        (
            (idx, max(0, min(position, final_length - 1)))
            for idx, position in active_fixed.items()
        ),
        key=lambda item: (item[1], item[0]),
    )

    result: List[Optional[int]] = [None] * final_length

    for idx, desired_position in normalized_fixed:
        position = desired_position

        while position < final_length and result[position] is not None:
            position += 1

        if position >= final_length:
            position = desired_position
            while position >= 0 and result[position] is not None:
                position -= 1

        if position >= 0:
            result[position] = idx

    free_cursor = 0
    for position in range(final_length):
        if result[position] is None:
            result[position] = free_items[free_cursor]
            free_cursor += 1

    return [int(idx) for idx in result if idx is not None]


def locks_on_correct_days(
    routes: List[List[int]],
    locked_day_for_index: Dict[int, int],
) -> bool:
    """
    Defensive check: every locked pseudo-attraction should only ever
    appear in the route for its own target day. Not blocking (a single
    target day per replan makes this impossible to violate today), but
    surfaced as a diagnostic in case future multi-day locking changes
    that guarantee.
    """
    for day_idx, route in enumerate(routes):
        for idx in route:
            expected_day = locked_day_for_index.get(idx)
            if expected_day is not None and expected_day != day_idx:
                return False
    return True

def start_nodes_for(
    day_routes: List[List[int]],
    origin_node: int = 0,
) -> List[int]:
    """
    Initial-plan semantics:

    Day 1 starts from the real trip origin.

    Day 2+ have no known stay anchor yet, so they
    start without an external inherited POI anchor.

    A future live-replan flow may explicitly provide
    a hotel/stay/current-location anchor.
    """
    return [
        origin_node if day_idx == 0 else -1
        for day_idx in range(len(day_routes))
    ]
def choose_cluster_start(
    route: List[int],
    distance_matrix: List[List[float]],
) -> Optional[int]:
    """
    Choose a medoid-like first POI for an unanchored day.

    The selected POI minimizes total road distance
    to all other POIs assigned to that day.
    """
    if not route:
        return None

    if len(route) == 1:
        return route[0]

    best_poi = None
    best_cost = float("inf")

    for candidate in route:
        candidate_node = candidate + 1

        total_cost = 0.0

        for other in route:
            if other == candidate:
                continue

            other_node = other + 1

            total_cost += distance_matrix[
                candidate_node
            ][other_node]

        if total_cost < best_cost:
            best_cost = total_cost
            best_poi = candidate

    return best_poi


def resolve_required_first_poi(
    route: List[int],
    distance_matrix: List[List[float]],
    start_node: int,
    fixed_positions: Optional[Dict[int, int]] = None,
) -> Optional[int]:
    """
    For unanchored days (start_node == -1), determine which POI is
    *required* to occupy position 0 of the final route:

      - if some activity has an exact fixed position of 0, that
        activity always wins (fixed-position semantics take priority
        over medoid selection);
      - otherwise, the cluster-medoid POI (choose_cluster_start) is
        the required first stop, since Day 2+ have no external anchor
        and should start from the geographically central POI in their
        cluster.

    Returns None for anchored days (start_node != -1) or empty routes,
    since there is no unanchored first-POI requirement to protect.
    Order-independent: only the *set* of POIs in `route` matters, not
    their current arrangement.
    """
    if start_node != -1 or not route:
        return None

    fixed_positions = fixed_positions or {}
    route_set = set(route)

    for idx, position in fixed_positions.items():
        if idx in route_set and int(position) == 0:
            return idx

    # Exclude items pinned to some other exact slot from medoid
    # candidacy -- they cannot be forced to the front, so they
    # shouldn't be selected as the "required" first POI either.
    fixed_idx_set = set(fixed_positions.keys())
    candidates = [i for i in route if i not in fixed_idx_set]
    if not candidates:
        candidates = route

    return choose_cluster_start(candidates, distance_matrix)


def two_opt(
    route: List[int],
    distance_matrix: List[List[float]],
    start_node: int = 0,
    max_passes: int = 30,
    locked_indices: Optional[set] = None,
    fixed_positions: Optional[Dict[int, int]] = None,
) -> List[int]:
    """
    2-opt local search for an open path starting at start_node.
    Locked activities cannot be reversed directly, and exact fixed
    positions are restored before every candidate evaluation.

    For unanchored days (start_node == -1), the required first POI
    (an exact fixed-slot-0 activity, or otherwise the cluster medoid)
    is seeded into position 0 up front, and ordinary 2-opt reversals
    are prevented from displacing it -- a reversal beginning at index
    0 always swaps a different element into the front, which would
    silently break the "day starts from the medoid" guarantee.
    """
    locked_indices = locked_indices or set()
    fixed_positions = fixed_positions or {}

    best = enforce_fixed_positions(route, fixed_positions)

    required_first = resolve_required_first_poi(
        best, distance_matrix, start_node, fixed_positions
    )

    if (
        required_first is not None
        and best
        and best[0] != required_first
        and required_first not in fixed_positions
    ):
        # No fixed-slot-0 activity is claiming this position, so the
        # medoid is free to be moved to the front. Fixed positions are
        # then re-applied in case this shifted anything else.
        reordered = [required_first] + [i for i in best if i != required_first]
        best = enforce_fixed_positions(reordered, fixed_positions)

    best_cost = route_distance(best, distance_matrix, start_node)

    for _ in range(max_passes):
        improved = False

        for i in range(len(best) - 1):
            if i == 0 and required_first is not None:
                # Reversing a segment starting at index 0 always moves
                # a different POI into the required first slot; skip it
                # to preserve the unanchored day's medoid/fixed start.
                continue

            for j in range(i + 1, len(best)):
                segment = best[i:j + 1]

                if any(idx in locked_indices for idx in segment):
                    continue

                candidate = best[:i] + list(reversed(segment)) + best[j + 1:]
                candidate = enforce_fixed_positions(candidate, fixed_positions)

                cost = route_distance(candidate, distance_matrix, start_node)

                if cost + EPS < best_cost:
                    best = candidate
                    best_cost = cost
                    improved = True

        if not improved:
            break

    return enforce_fixed_positions(best, fixed_positions)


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
    locked_indices: Optional[set] = None,
) -> Dict[str, Any]:
    locked_indices = locked_indices or set()

    current_time = float(day_start_minute)
    current_node = start_node

    timeline = []
    total_distance = 0.0
    total_travel = 0.0
    time_window_violation = 0.0

    for position, idx in enumerate(route):
        node = idx + 1
        attraction = attractions[idx]

        # Day 2+ initial planning may be unanchored (current_node == -1).
        # The first POI is already the chosen cluster-medoid start, so
        # there is no external inbound travel leg to simulate, and the
        # sentinel must never be used to index the matrices.
        if current_node == -1 and position == 0:
            leg_distance = 0.0
            leg_travel = 0.0
        else:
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
            **attraction_to_dict(attraction, locked=idx in locked_indices),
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
    day_start_nodes: Optional[List[int]] = None,
    travel_weight: float = W_TRAVEL,
    preferred_categories: Optional[List[str]] = None,
    locked_indices: Optional[set] = None,
) -> Dict[str, Any]:
    locked_indices = locked_indices or set()
    day_start_nodes = day_start_nodes or start_nodes_for(day_routes)

    total_distance = 0.0
    total_travel = 0.0
    total_overload = 0.0
    total_window_violation = 0.0
    total_backtracking = 0.0

    covered = {idx for route in day_routes for idx in route}
    total_cost = sum(attractions[idx].average_cost for idx in covered)

    simulations = []

    for route, start_node in zip(day_routes, day_start_nodes):
        sim = simulate_route(
            route,
            attractions,
            distance_matrix,
            time_matrix,
            day_start_minute,
            daily_limit,
            day_end_minute,
            start_node=start_node,
            locked_indices=locked_indices,
        )
        simulations.append(sim)

        total_distance += sim["totalDistanceKm"]
        total_travel += sim["totalTravelMinutes"]
        total_overload += sim["overloadMinutes"]
        total_window_violation += sim["timeWindowViolationMinutes"]
        total_backtracking += backtracking_penalty(route, attractions)

    # Raw currency overage, for display/reporting.
    budget_violation_amount = max(0.0, total_cost - budget)

    # Percent-of-budget overage, for the objective — keeps this term
    # on a comparable scale to the other (dimensionless) penalties instead
    # of swamping everything else whenever attraction costs are in the
    # thousands (see normalized_budget_violation docstring).
    budget_violation = normalized_budget_violation(total_cost, budget)

    uncovered = max(0, len(attractions) - len(covered))

    preferred_bonus = 0.0
    if preferred_categories:
        matched = sum(
            1 for idx in covered
            if attraction_matches_categories(attractions[idx], preferred_categories)
        )
        preferred_bonus = W_PREFERRED * matched

    objective = (
        travel_weight * total_travel
        + W_DISTANCE * total_distance
        + W_BUDGET * budget_violation
        + W_OVERLOAD * total_overload
        + W_TIME_WINDOW * total_window_violation
        + W_BACKTRACK * total_backtracking
        + W_UNCOVERED * uncovered
        - preferred_bonus
    )

    return {
        "objective": objective,
        "totalDistanceKm": total_distance,
        "totalTravelMinutes": total_travel,
        "totalOverloadMinutes": total_overload,
        "totalTimeWindowViolationMinutes": total_window_violation,
        "totalBacktrackingPenalty": total_backtracking,
        "totalCost": total_cost,
        "budgetViolation": budget_violation_amount,
        "normalizedBudgetViolation": budget_violation,
        "coveredCount": len(covered),
        "uncoveredCount": uncovered,
        "preferredBonus": preferred_bonus,
        "simulations": simulations,
    }


# ============================================================
# 8. CROSS-DAY LOCAL SEARCH
#    (LOCK-AWARE, DAY-START-AWARE)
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
    travel_weight: float = W_TRAVEL,
    preferred_categories: Optional[List[str]] = None,
    locked_indices: Optional[set] = None,
    fixed_positions: Optional[Dict[int, int]] = None,
) -> Tuple[List[List[int]], Dict[str, Any]]:
    """
    Variable-neighborhood local search:
    - relocate one POI between days
    - swap one POI across days
    - drop one POI entirely (repairs budget infeasibility, since
      relocate/swap alone can't change total selected cost)

    Locked/fixed-position activities are never relocated, swapped, or
    dropped. Start nodes are recomputed after candidate moves so
    Day 1 remains origin-aware and Day 2+ remain unanchored until an
    explicit live anchor is provided.
    """
    locked_indices = locked_indices or set()
    fixed_positions = fixed_positions or {}

    def is_locked(idx: int) -> bool:
        return idx in locked_indices or idx in fixed_positions

    def reoptimize_day(route: List[int], start_node: int) -> List[int]:
        route = enforce_fixed_positions(route, fixed_positions)

        if start_node == -1 and route:
            # A relocate/swap/drop just changed this day's cluster
            # membership, so the previous medoid may no longer be the
            # best (or even present) first POI -- recompute it before
            # handing off to 2-opt, which will also protect it during
            # local search.
            required_first = resolve_required_first_poi(
                route, distance_matrix, start_node, fixed_positions
            )
            if (
                required_first is not None
                and route[0] != required_first
                and required_first not in fixed_positions
            ):
                reordered = [required_first] + [
                    i for i in route if i != required_first
                ]
                route = enforce_fixed_positions(reordered, fixed_positions)

        return two_opt(
            route,
            distance_matrix,
            start_node=start_node,
            locked_indices=locked_indices,
            fixed_positions=fixed_positions,
        )

    def eval_routes(routes: List[List[int]]) -> Dict[str, Any]:
        normalized_routes = [
            enforce_fixed_positions(route, fixed_positions)
            for route in routes
        ]
        day_start_nodes = start_nodes_for(normalized_routes)
        return evaluate_solution(
            normalized_routes,
            attractions,
            distance_matrix,
            time_matrix,
            day_start_minute,
            daily_limit,
            day_end_minute,
            budget,
            day_start_nodes=day_start_nodes,
            travel_weight=travel_weight,
            preferred_categories=preferred_categories,
            locked_indices=locked_indices,
        )

    best_routes = [
        enforce_fixed_positions(r[:], fixed_positions) for r in day_routes
    ]
    best_eval = eval_routes(best_routes)

    for _ in range(max_passes):
        improved = False

        # ---------- Relocate ----------
        for src in range(len(best_routes)):
            for dst in range(len(best_routes)):
                if src == dst:
                    continue

                for pos in range(len(best_routes[src])):
                    moved = best_routes[src][pos]
                    if is_locked(moved):
                        continue

                    for insert_at in range(len(best_routes[dst]) + 1):
                        candidate = [r[:] for r in best_routes]
                        candidate[src].pop(pos)
                        candidate[dst].insert(insert_at, moved)

                        cand_start_nodes = start_nodes_for(candidate)
                        candidate[src] = reoptimize_day(
                            candidate[src], cand_start_nodes[src]
                        )
                        candidate[dst] = reoptimize_day(
                            candidate[dst], cand_start_nodes[dst]
                        )

                        ev = eval_routes(candidate)

                        if ev["objective"] + EPS < best_eval["objective"]:
                            best_routes = [
                                enforce_fixed_positions(r, fixed_positions)
                                for r in candidate
                            ]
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
                    if is_locked(best_routes[d1][i]):
                        continue
                    for j in range(len(best_routes[d2])):
                        if is_locked(best_routes[d2][j]):
                            continue

                        candidate = [r[:] for r in best_routes]
                        candidate[d1][i], candidate[d2][j] = (
                            candidate[d2][j], candidate[d1][i]
                        )

                        cand_start_nodes = start_nodes_for(candidate)
                        candidate[d1] = reoptimize_day(
                            candidate[d1], cand_start_nodes[d1]
                        )
                        candidate[d2] = reoptimize_day(
                            candidate[d2], cand_start_nodes[d2]
                        )

                        ev = eval_routes(candidate)

                        if ev["objective"] + EPS < best_eval["objective"]:
                            best_routes = [
                                enforce_fixed_positions(r, fixed_positions)
                                for r in candidate
                            ]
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

        # ---------- Drop ----------
        for day in range(len(best_routes)):
            for pos in range(len(best_routes[day])):
                dropped = best_routes[day][pos]
                if is_locked(dropped):
                    continue

                candidate = [r[:] for r in best_routes]
                candidate[day].pop(pos)

                cand_start_nodes = start_nodes_for(candidate)
                candidate[day] = reoptimize_day(
                    candidate[day], cand_start_nodes[day]
                )

                ev = eval_routes(candidate)

                if ev["objective"] + EPS < best_eval["objective"]:
                    best_routes = [
                        enforce_fixed_positions(r, fixed_positions)
                        for r in candidate
                    ]
                    best_eval = ev
                    improved = True
                    break
            if improved:
                break

        if not improved:
            break

    return best_routes, best_eval


# ============================================================
# 9. ENDPOINTS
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
    effective_travel_weight = get_effective_travel_weight(constraints)
    preferred_categories = (
        constraints.preferred_categories if constraints else None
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
    # A. FEASIBILITY FILTERING (no early return yet — locked-only
    #    replans must survive an empty feasible list)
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

    candidate_attraction_count = len(feasible)

    # --------------------------------------------------------
    # B. TARGET-DAY RESOLUTION
    #    Handles total_days=1 single-day replans, where target_day
    #    refers to a day number in a larger existing trip rather than
    #    an index into a total_days-sized array here.
    # --------------------------------------------------------
    is_single_day_replan = (
        constraints
        and constraints.target_day is not None
        and total_days == 1
    )

    target_idx: Optional[int] = None
    if constraints and constraints.target_day is not None:
        if is_single_day_replan:
            target_idx = 0
        elif 1 <= constraints.target_day <= total_days:
            target_idx = constraints.target_day - 1

    def day_number_for_index(idx: int) -> int:
        if is_single_day_replan:
            return constraints.target_day
        return idx + 1

    has_locked_activities = bool(
        constraints
        and constraints.locked_activities
        and target_idx is not None
    )

    # --------------------------------------------------------
    # C. EMPTY-INPUT EARLY RETURN
    #    Only short-circuits when there are truly no attractions to
    #    route AND no locked activities to place.
    # --------------------------------------------------------
    if not feasible and not has_locked_activities:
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
                {"dayNumber": day_number_for_index(idx), "route": []}
                for idx in range(total_days)
            ],
        }

    # --------------------------------------------------------
    # D. LOCKED ACTIVITIES -> PSEUDO-ATTRACTIONS
    # --------------------------------------------------------
    locked_pseudo_attractions: List[Attraction] = []
    fixed_position_for_index: Dict[int, int] = {}
    locked_day_for_index: Dict[int, int] = {}
    locked_indices: set = set()

    if has_locked_activities:
        for offset, activity in enumerate(constraints.locked_activities):
            pseudo_index = candidate_attraction_count + offset
            locked_pseudo_attractions.append(
                locked_activity_to_pseudo_attraction(
                    activity,
                    payload.start_latitude,
                    payload.start_longitude,
                )
            )
            locked_indices.add(pseudo_index)
            desired_position = (
                activity.position if activity.position is not None else offset
            )
            fixed_position_for_index[pseudo_index] = desired_position
            locked_day_for_index[pseudo_index] = target_idx

    all_attractions: List[Attraction] = feasible + locked_pseudo_attractions

    # --------------------------------------------------------
    # E. MATRIX CONSTRUCTION (built over ALL attractions, incl. locked)
    # --------------------------------------------------------
    distance_matrix, time_matrix, matrix_diagnostics = await build_travel_matrix(
        all_attractions,
        payload.start_latitude,
        payload.start_longitude,
    )

    # --------------------------------------------------------
    # F. CAPACITY-AWARE DAY PARTITION (real attractions only)
    # --------------------------------------------------------
    clusters = capacity_aware_partition(
        feasible,
        total_days,
        effective_daily_limit,
        payload.start_latitude,
        payload.start_longitude,
    )

    if target_idx is not None and locked_pseudo_attractions:
        clusters[target_idx].extend(sorted(locked_indices))

    # --------------------------------------------------------
    # G. ORIGIN-AWARE / UNANCHORED INITIAL ROUTES + 2-OPT
    #
    #    Day 1 is origin-aware (start_node = 0).
    #    Day 2+ have no known stay anchor and use the sentinel
    #    start_node = -1, resolved internally via a cluster-medoid
    #    start. No previous day's endpoint is ever inherited.
    # --------------------------------------------------------
    initial_routes: List[List[int]] = []

    for day_idx, cluster in enumerate(clusters):
        route_start_node = (
            0
            if day_idx == 0
            else -1
        )

        seed_route = nearest_neighbor_route(
            cluster,
            distance_matrix,
            start_node=route_start_node,
        )

        seed_route = enforce_fixed_positions(
            seed_route,
            fixed_position_for_index,
        )

        improved_route = two_opt(
            seed_route,
            distance_matrix,
            start_node=route_start_node,
            locked_indices=locked_indices,
            fixed_positions=fixed_position_for_index,
        )

        initial_routes.append(
            improved_route
        )

    baseline_start_nodes = start_nodes_for(initial_routes)
    baseline_eval = evaluate_solution(
        initial_routes,
        all_attractions,
        distance_matrix,
        time_matrix,
        day_start_minute,
        effective_daily_limit,
        day_end_minute,
        effective_budget,
        day_start_nodes=baseline_start_nodes,
        travel_weight=effective_travel_weight,
        preferred_categories=preferred_categories,
        locked_indices=locked_indices,
    )

    # --------------------------------------------------------
    # H. CROSS-DAY RELOCATE/SWAP/DROP LOCAL SEARCH
    # --------------------------------------------------------
    optimized_routes, optimized_eval = optimize_cross_day(
        initial_routes,
        all_attractions,
        distance_matrix,
        time_matrix,
        day_start_minute,
        effective_daily_limit,
        day_end_minute,
        effective_budget,
        travel_weight=effective_travel_weight,
        preferred_categories=preferred_categories,
        locked_indices=locked_indices,
        fixed_positions=fixed_position_for_index,
    )

    # --------------------------------------------------------
    # I. OPTIONAL TARGET-DAY MAX-ACTIVITY CONSTRAINT
    #    Never drops a locked activity — only trims free items.
    #    Surfaces whether the requested cap was actually satisfiable.
    # --------------------------------------------------------
    max_activities_satisfied: Optional[bool] = None

    if (
        constraints
        and constraints.max_activities is not None
        and target_idx is not None
        and 0 <= target_idx < len(optimized_routes)
    ):
        route = optimized_routes[target_idx]
        locked_count = sum(1 for idx in route if idx in locked_indices)
        max_activities = max(0, constraints.max_activities)

        max_activities_satisfied = locked_count <= max_activities
        max_free = max(0, max_activities - locked_count)

        kept: List[int] = []
        free_kept = 0
        for idx in route:
            if idx in locked_indices:
                kept.append(idx)
            elif free_kept < max_free:
                kept.append(idx)
                free_kept += 1

        trimmed_route = enforce_fixed_positions(
             kept,
             fixed_position_for_index,
)       
        trimmed_start_nodes = start_nodes_for(
    optimized_routes
)        
        optimized_routes[target_idx] = two_opt(
    trimmed_route,
    distance_matrix,
    start_node=trimmed_start_nodes[target_idx],
    locked_indices=locked_indices,
    fixed_positions=fixed_position_for_index,
)

        
        optimized_eval = evaluate_solution(
            optimized_routes,
            all_attractions,
            distance_matrix,
            time_matrix,
            day_start_minute,
            effective_daily_limit,
            day_end_minute,
            effective_budget,
            day_start_nodes=trimmed_start_nodes,
            travel_weight=effective_travel_weight,
            preferred_categories=preferred_categories,
            locked_indices=locked_indices,
        )

    # --------------------------------------------------------
    # J. LOCK DAY-OWNERSHIP DIAGNOSTIC (defensive, non-blocking)
    # --------------------------------------------------------
    locks_valid = locks_on_correct_days(optimized_routes, locked_day_for_index)

    # --------------------------------------------------------
    # K. FINAL STRUCTURED TIMELINE
    # --------------------------------------------------------
    itinerary = []
    final_start_nodes = start_nodes_for(optimized_routes)

    for day_index, route in enumerate(optimized_routes):
        day_number = day_number_for_index(day_index)

        sim = simulate_route(
            route,
            all_attractions,
            distance_matrix,
            time_matrix,
            day_start_minute,
            effective_daily_limit,
            day_end_minute,
            start_node=final_start_nodes[day_index],
            locked_indices=locked_indices,
        )

        itinerary.append({
            "dayNumber": day_number,
            "route": sim["timeline"],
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

    # --------------------------------------------------------
    # L. ATTRACTION-COUNT SEMANTICS (real attractions only)
    # --------------------------------------------------------
    covered_candidate_indices = {
        idx
        for route in optimized_routes
        for idx in route
        if idx < candidate_attraction_count
    }
    covered_candidate_count = len(covered_candidate_indices)
    uncovered_candidate_count = max(
        0, candidate_attraction_count - covered_candidate_count
    )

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
            "attractionsCovered": covered_candidate_count,
            "uncoveredCount": uncovered_candidate_count,
            "lockedActivityCount": len(locked_indices),
            "maxActivitiesConstraintSatisfied": max_activities_satisfied,
            "totalEstimatedCost": round(optimized_eval["totalCost"], 2),
            "tripType": trip_type,
            "replanned": constraints is not None,
            "targetDay": constraints.target_day if constraints else None,
            "effectiveBudget": round(effective_budget, 2),
            "effectiveDailyTimeLimit": effective_daily_limit,
            "effectiveTravelWeight": effective_travel_weight,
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
                "+cross-day-relocate-swap-drop"
                "+locked-activity-fixed-positions"
                "+cluster-medoid-unanchored-starts"
                "+normalized-budget-objective"
            ),
            "dayStartStrategy": "origin-day1-cluster-medoid-day2plus",
            "baselineObjective": round(baseline_objective, 3),
            "optimizedObjective": round(optimized_objective, 3),
            "objectiveImprovementPercent": round(improvement_percent, 2),
            "totalDistanceKm": round(optimized_eval["totalDistanceKm"], 2),
            "totalTravelMinutes": round(optimized_eval["totalTravelMinutes"], 2),
            "budgetViolation": round(optimized_eval["budgetViolation"], 2),
            "normalizedBudgetViolation": round(
                optimized_eval["normalizedBudgetViolation"], 2
            ),
            "overloadMinutes": round(optimized_eval["totalOverloadMinutes"], 2),
            "timeWindowViolationMinutes": round(
                optimized_eval["totalTimeWindowViolationMinutes"], 2
            ),
            "backtrackingPenalty": round(
                optimized_eval["totalBacktrackingPenalty"], 3
            ),
            "preferredCategoryBonus": round(
                optimized_eval["preferredBonus"], 3
            ),
            "uncoveredCount": uncovered_candidate_count,
            "locksOnCorrectDays": locks_valid,
            "objectiveWeights": {
                "travel": effective_travel_weight,
                "distance": W_DISTANCE,
                "budgetViolation": W_BUDGET,
                "dailyOverload": W_OVERLOAD,
                "timeWindowViolation": W_TIME_WINDOW,
                "backtracking": W_BACKTRACK,
                "uncovered": W_UNCOVERED,
                "preferred": W_PREFERRED,
            },
        },
        "days": itinerary,
    }