
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field
from typing import List, Optional, Tuple, Dict, Any
import math
import os
import asyncio
from pathlib import Path
from datetime import date
from dotenv import load_dotenv
from advanced_planner import (
    geoapify_matrix, geoapify_route_geometry,
    improve_across_days, route_quality,
)

# Local uvicorn runs load the backend's existing .env. In Docker, Compose
# injects environment variables directly and this file is absent.
load_dotenv(Path(__file__).resolve().parents[1] / ".env", override=False)

try:
    import httpx
except ImportError:
    httpx = None


# ============================================================
# APP
# ============================================================

app = FastAPI(
    title="TripMitra DSA Route Optimization Engine",
    version="2.0.0",
)


# ============================================================
# CONFIGURATION
# ============================================================

EARTH_RADIUS_KM = 6371.0
AVG_SPEED_KMH = 25.0
EPS = 1e-9

ROAD_MATRIX_ENABLED = (
    os.getenv("ROAD_MATRIX_ENABLED", "false")
    .lower()
    == "true"
)

ROAD_MATRIX_BASE_URL = os.getenv(
    "ROAD_MATRIX_BASE_URL",
    "https://router.project-osrm.org",
)

ROAD_MATRIX_TIMEOUT_SECONDS = float(
    os.getenv(
        "ROAD_MATRIX_TIMEOUT_SECONDS",
        "20",
    )
)


# ============================================================
# 1. REQUEST MODELS
# ============================================================

class UserPreferences(BaseModel):
    interests: List[str] = Field(
        default_factory=list
    )


class Attraction(BaseModel):
    stop_id: Optional[str] = None
    must_visit: bool = True
    name: str

    category: Optional[str] = None
    categories: List[str] = Field(
        default_factory=list
    )

    estimated_duration: int = 60

    rating: float = 0.0
    popularity: float = 0.0
    score: float = 0.0

    has_wiki_link: bool = False

    formatted: Optional[str] = None

    latitude: float
    longitude: float

    opening_time: Optional[str] = None
    closing_time: Optional[str] = None
    opening_hours_by_weekday: Optional[Dict[int, List[List[str]]]] = None


class TripRequest(BaseModel):
    preferences: UserPreferences

    attractions: List[Attraction]

    start_latitude: float
    start_longitude: float
    destination_latitude: Optional[float] = None
    destination_longitude: Optional[float] = None
    hotel_latitude: Optional[float] = None
    hotel_longitude: Optional[float] = None
    hotel_address: Optional[str] = None
    local_mode: str = "drive"
    static_pune_demo: bool = False
    traveler_count: int = Field(default=1, ge=1, le=100)
    trip_start_date: Optional[date] = None

    total_days: int = Field(
        ge=1,
        le=30,
    )

    daily_time_limit: int = Field(
        default=660,
        ge=60,
    )

    day_start_time: str = "09:00"
    day_end_time: str = "20:00"


class ReorderDayRequest(BaseModel):
    start_latitude: float = Field(ge=-90, le=90)
    start_longitude: float = Field(ge=-180, le=180)
    start_label: str = "Day starting address"
    stops: List[Attraction] = Field(min_length=1, max_length=40)
    local_mode: str = "drive"
    static_pune_demo: bool = False


# ============================================================
# 2. BASIC UTILITIES
# ============================================================

def parse_hhmm(value: Optional[str]) -> Optional[int]:
    if not value:
        return None

    try:
        hour, minute = map(
            int,
            value.split(":")
        )

        if not (
            0 <= hour <= 23
            and 0 <= minute <= 59
        ):
            return None

        return hour * 60 + minute

    except (ValueError, TypeError):
        return None


def minutes_to_hhmm(minutes: float) -> str:
    value = int(round(minutes))

    if value < 0 or value >= 24 * 60:
        raise ValueError(
            f"Time outside same-day range: {value}"
        )

    return (
        f"{value // 60:02d}:"
        f"{value % 60:02d}"
    )


def haversine_distance(
    lat1: float,
    lon1: float,
    lat2: float,
    lon2: float,
) -> float:
    lat1_rad = math.radians(lat1)
    lon1_rad = math.radians(lon1)

    lat2_rad = math.radians(lat2)
    lon2_rad = math.radians(lon2)

    dlat = lat2_rad - lat1_rad
    dlon = lon2_rad - lon1_rad

    a = (
        math.sin(dlat / 2) ** 2
        + math.cos(lat1_rad)
        * math.cos(lat2_rad)
        * math.sin(dlon / 2) ** 2
    )

    c = 2 * math.atan2(
        math.sqrt(a),
        math.sqrt(1 - a),
    )

    return EARTH_RADIUS_KM * c


def attraction_to_dict(
    attraction: Attraction
) -> Dict[str, Any]:
    return {
        "name": attraction.name,
        "category": attraction.category,
        "categories": attraction.categories,

        "estimated_duration":
            attraction.estimated_duration,

        "rating": attraction.rating,
        "popularity": attraction.popularity,
        "score": attraction.score,

        "has_wiki_link":
            attraction.has_wiki_link,

        "formatted":
            attraction.formatted,

        "latitude":
            attraction.latitude,

        "longitude":
            attraction.longitude,

        "opening_time":
            attraction.opening_time,

        "closing_time":
            attraction.closing_time,
    }

# ============================================================
# 3. WEIGHTED GRAPH / TRAVEL MATRIX
#
# Matrix node mapping:
#
# 0      -> trip origin
# i + 1  -> attractions[i]
#
# Concepts:
# - weighted graph
# - adjacency matrix
# - O(n^2) preprocessing
# ============================================================

def build_haversine_matrix(
    attractions: List[Attraction],
    start_latitude: float,
    start_longitude: float,
) -> Tuple[
    List[List[float]],
    List[List[float]]
]:
    points = [
        (
            start_latitude,
            start_longitude,
        )
    ]

    points.extend(
        (
            attraction.latitude,
            attraction.longitude,
        )
        for attraction in attractions
    )

    n = len(points)

    distance_matrix = [
        [0.0] * n
        for _ in range(n)
    ]

    time_matrix = [
        [0.0] * n
        for _ in range(n)
    ]

    for i in range(n):
        for j in range(n):
            if i == j:
                continue

            lat1, lon1 = points[i]
            lat2, lon2 = points[j]

            distance_km = haversine_distance(
                lat1,
                lon1,
                lat2,
                lon2,
            )

            travel_minutes = (
                distance_km
                / AVG_SPEED_KMH
                * 60.0
            )

            distance_matrix[i][j] = (
                distance_km
            )

            time_matrix[i][j] = (
                travel_minutes
            )

    return distance_matrix, time_matrix


async def build_osrm_matrix(
    attractions: List[Attraction],
    start_latitude: float,
    start_longitude: float,
) -> Optional[
    Tuple[
        List[List[float]],
        List[List[float]]
    ]
]:
    if (
        not ROAD_MATRIX_ENABLED
        or httpx is None
    ):
        return None

    points = [
        (
            start_latitude,
            start_longitude,
        )
    ]

    points.extend(
        (
            attraction.latitude,
            attraction.longitude,
        )
        for attraction in attractions
    )

    coordinates = ";".join(
        f"{lon},{lat}"
        for lat, lon in points
    )

    url = (
        f"{ROAD_MATRIX_BASE_URL}"
        f"/table/v1/driving/"
        f"{coordinates}"
    )

    params = {
        "annotations": "distance,duration"
    }

    try:
        async with httpx.AsyncClient(
            timeout=ROAD_MATRIX_TIMEOUT_SECONDS
        ) as client:
            response = await client.get(
                url,
                params=params,
            )

            response.raise_for_status()

            payload = response.json()

        raw_distances = payload.get(
            "distances"
        )

        raw_durations = payload.get(
            "durations"
        )

        if (
            not raw_distances
            or not raw_durations
        ):
            return None

        n = len(points)

        if (
            len(raw_distances) != n
            or len(raw_durations) != n
        ):
            return None

        distance_matrix = [
            [0.0] * n
            for _ in range(n)
        ]

        time_matrix = [
            [0.0] * n
            for _ in range(n)
        ]

        for i in range(n):
            for j in range(n):
                distance_meters = (
                    raw_distances[i][j]
                )

                duration_seconds = (
                    raw_durations[i][j]
                )

                if (
                    distance_meters is None
                    or duration_seconds is None
                ):
                    return None

                distance_matrix[i][j] = (
                    float(distance_meters)
                    / 1000.0
                )

                time_matrix[i][j] = (
                    float(duration_seconds)
                    / 60.0
                )

        return (
            distance_matrix,
            time_matrix,
        )

    except Exception as error:
        print(
            "OSRM matrix failed. "
            "Using Haversine fallback:",
            str(error),
        )

        return None


async def build_travel_matrix(
    attractions: List[Attraction],
    start_latitude: float,
    start_longitude: float,
    mode: str = "drive",
    static_pune_demo: bool = False,
):
    mode = mode if mode in ("drive", "walk", "bicycle") else "drive"
    points = [(start_latitude, start_longitude)] + [
        (float(a["latitude"]), float(a["longitude"])) if isinstance(a, dict)
        else (float(a.latitude), float(a.longitude))
        for a in attractions
    ]
    if static_pune_demo:
        # Stable demo estimates for the curated Pune catalog. These are not
        # Geoapify road distances, and are labeled as estimates in the response.
        road_factor = {"drive": 1.28, "walk": 1.12, "bicycle": 1.18}[mode]
        speed_kmh = {"drive": 22.0, "walk": 4.5, "bicycle": 14.0}[mode]
        distances = [[0.0] * len(points) for _ in points]
        durations = [[0.0] * len(points) for _ in points]
        for i, (lat_a, lon_a) in enumerate(points):
            for j, (lat_b, lon_b) in enumerate(points):
                if i == j:
                    continue
                estimate_km = haversine_distance(lat_a, lon_a, lat_b, lon_b) * road_factor
                distances[i][j] = estimate_km
                durations[i][j] = estimate_km / speed_kmh * 60.0
        return distances, durations, {
            "provider": "static_pune_demo",
            "fallbackUsed": False,
            "mode": mode,
            "status": "static_estimate",
            "distanceBasis": "straight_line_scaled_estimate",
            "liveTraffic": False,
        }
    key = os.getenv("GEOAPIFY_API_KEY", "")
    try:
        geo_result, geo_status = await asyncio.wait_for(
            geoapify_matrix(points, key, mode, int(os.getenv("GEOAPIFY_MATRIX_MAX_CELLS", "2500"))),
            timeout=15.0,
        )
    except asyncio.TimeoutError:
        geo_result, geo_status = None, "timeout"
    if geo_result is None:
        if geo_status == "unreachable":
            raise HTTPException(status_code=422, detail="Geoapify could not connect all selected locations. Check the selected places or travel mode.")
        if geo_status == "not_configured":
            raise HTTPException(status_code=503, detail="Geoapify routing is not configured. Add GEOAPIFY_API_KEY and try again.")
        raise HTTPException(status_code=503, detail=f"Geoapify road-distance data is unavailable ({geo_status}). No approximate itinerary was created.")
    return *geo_result, {"provider": "geoapify", "fallbackUsed": False, "mode": mode, "status": geo_status}


# ============================================================
# 4. ROUTE COST
# ============================================================

def route_travel_time(
    route: List[int],
    time_matrix: List[List[float]],
    start_node: int = 0,
) -> float:
    if not route:
        return 0.0

    total = 0.0

    # -1 means an unanchored local day:
    # the first POI is the day's local starting point,
    # so no artificial inbound trip is charged.
    if start_node == -1:
        current_node = route[0] + 1
        remaining_route = route[1:]
    else:
        current_node = start_node
        remaining_route = route

    for attraction_idx in remaining_route:
        node = attraction_idx + 1
        total += time_matrix[current_node][node]
        current_node = node

    return total


def route_distance(
    route: List[int],
    distance_matrix: List[List[float]],
    start_node: int = 0,
) -> float:
    if not route:
        return 0.0

    total = 0.0

    if start_node == -1:
        current_node = route[0] + 1
        remaining_route = route[1:]
    else:
        current_node = start_node
        remaining_route = route

    for attraction_idx in remaining_route:
        node = attraction_idx + 1
        total += distance_matrix[current_node][node]
        current_node = node

    return total


# ============================================================
# 5. GREEDY CAPACITY-AWARE DAY PARTITIONING
#
# Concepts:
# - greedy algorithms
# - partitioning
# - load balancing
#
# Goal:
# - keep nearby POIs together
# - balance visit workload
# - never duplicate a POI
# ============================================================

def cluster_centroid(
    cluster: List[int],
    attractions: List[Attraction],
    start_latitude: float,
    start_longitude: float,
) -> Tuple[float, float]:
    if not cluster:
        return (
            start_latitude,
            start_longitude,
        )

    latitude = sum(
        attractions[idx].latitude
        for idx in cluster
    ) / len(cluster)

    longitude = sum(
        attractions[idx].longitude
        for idx in cluster
    ) / len(cluster)

    return latitude, longitude


def estimated_day_load(
    cluster: List[int],
    attractions: List[Attraction],
) -> float:
    return sum(
        max(
            1,
            attraction.estimated_duration,
        )
        for attraction in (
            attractions[idx]
            for idx in cluster
        )
    )


def capacity_aware_partition(attractions, total_days, daily_time_limit,
                             day_start_minute, day_end_minute, distance_matrix=None):
    """Seed geographic groups; daily capacity is a constraint, not a count target."""
    if total_days <= 0:
        return []
    n = len(attractions)
    if not n:
        return [[] for _ in range(total_days)]
    active = min(n, total_days)
    def distance(i, j):
        if distance_matrix is not None:
            return (distance_matrix[i + 1][j + 1] + distance_matrix[j + 1][i + 1]) / 2
        return haversine_distance(attractions[i].latitude, attractions[i].longitude,
                                  attractions[j].latitude, attractions[j].longitude)
    first = min(range(n), key=lambda i: (distance_matrix[0][i + 1] if distance_matrix else i, i))
    seeds = [first]
    while len(seeds) < active:
        seeds.append(max((i for i in range(n) if i not in seeds),
                         key=lambda i: (min(distance(i, x) for x in seeds), -i)))
    groups = [[i] for i in seeds]
    remaining = sorted((i for i in range(n) if i not in seeds),
                       key=lambda i: (-min(distance(i, x) for x in seeds), i))
    for i in remaining:
        def cost(day):
            group = groups[day]
            return (sum(distance(i, j) for j in group) / len(group), day)
        day = min(range(active), key=cost)
        groups[day].append(i)
    return groups + [[] for _ in range(total_days - active)]


# ============================================================
# 6. NEAREST-NEIGHBOR TSP HEURISTIC
#
# Concept:
# - greedy graph heuristic
# - visited hash set
#
# Complexity:
# O(k^2) per day
# ============================================================

def nearest_neighbor_route(
    cluster: List[int],
    time_matrix: List[List[float]],
    start_node: int = 0,
    first_poi: Optional[int] = None,
) -> List[int]:
    if not cluster:
        return []

    unvisited = set(cluster)
    route = []

    if start_node == -1:
        # Local/unanchored day: explicitly choose the first
        # real POI instead of pretending that POI is an
        # external matrix start node.
        if first_poi is None or first_poi not in unvisited:
            first_poi = next(iter(unvisited))

        route.append(first_poi)
        unvisited.remove(first_poi)
        current_node = first_poi + 1
    else:
        current_node = start_node

    while unvisited:
        next_idx = min(
            unvisited,
            key=lambda idx: (time_matrix[current_node][idx + 1], idx),
        )

        route.append(next_idx)
        unvisited.remove(next_idx)
        current_node = next_idx + 1

    return route


# ============================================================
# 7. 2-OPT LOCAL SEARCH
#
# Concept:
# - local search
# - segment reversal
# - TSP route improvement
#
# Complexity:
# approximately O(k^2 * iterations)
# ============================================================

def two_opt(
    route: List[int],
    distance_matrix: List[List[float]],
    start_node: int = 0,
    max_passes: int = 25,
) -> List[int]:
    if len(route) < 4:
        return route[:]

    best_route = route[:]

    best_cost = route_distance(
        best_route,
        distance_matrix,
        start_node,
    )

    passes = 0
    improved = True

    while (
        improved
        and passes < max_passes
    ):
        improved = False
        passes += 1

        for i in range(
            len(best_route) - 1
        ):
            for j in range(
                i + 2,
                len(best_route) + 1,
            ):
                candidate = (
                    best_route[:i]
                    + list(
                        reversed(
                            best_route[i:j]
                        )
                    )
                    + best_route[j:]
                )

                candidate_cost = route_distance(
                    candidate,
                    distance_matrix,
                    start_node,
                )

                if (
                    candidate_cost
                    + EPS
                    < best_cost
                ):
                    best_route = candidate
                    best_cost = candidate_cost
                    improved = True

        # Continue another pass only
        # if an improvement occurred.

    return best_route


# ============================================================
# 8. SEQUENTIAL SCHEDULE SIMULATION
#
# Concepts:
# - greedy scheduling
# - interval constraints
# - deterministic simulation
#
# Hard guarantee:
# next_start >= previous_end + travel_time
#
# Invalid POIs go to overflow.
# They are NOT appended after day end.
# ============================================================

def simulate_route(
    route: List[int],
    attractions: List[Attraction],
    distance_matrix: List[List[float]],
    time_matrix: List[List[float]],
    day_start_minute: int,
    daily_time_limit: int,
    day_end_minute: int,
    start_node: int = 0,
    end_node: Optional[int] = None,
    weekday: Optional[int] = None,
) -> Dict[str, Any]:
    current_time = float(day_start_minute)
    current_node = start_node

    timeline = []
    scheduled_indices = []
    overflow_indices = []

    total_distance = 0.0
    total_travel = 0.0
    total_wait = 0.0

    for position, idx in enumerate(route):
        attraction = attractions[idx]
        node = idx + 1

        # Day 2+ uses start_node=-1. The first POI is treated
        # as the local day anchor, so it starts without fake
        # travel from the original trip origin.
        if current_node == -1:
            leg_distance = 0.0
            leg_travel = 0.0
        else:
            leg_distance = distance_matrix[current_node][node]
            leg_travel = time_matrix[current_node][node]

        arrival = current_time + leg_travel

        duration = max(1, attraction.estimated_duration)
        start = arrival
        closing = parse_hhmm(attraction.closing_time)
        windows = attraction.opening_hours_by_weekday
        if windows is not None and weekday is not None and weekday in windows:
            start = None
            for window in sorted(windows[weekday]):
                if len(window) != 2:
                    continue
                opens, closes = map(parse_hhmm, window)
                if opens is not None and closes is not None and max(arrival, opens) + duration <= closes:
                    start = max(arrival, opens)
                    break
            if start is None:
                overflow_indices.append(idx)
                continue
            closing = None
        else:
            opening = parse_hhmm(attraction.opening_time)
            if opening is not None:
                start = max(start, opening)
        wait = max(0.0, start - arrival)
        end = start + duration
        violates_closing = closing is not None and end > closing

        violates_day_end = end > day_end_minute

        violates_daily_limit = (
            end - day_start_minute
            > daily_time_limit
        )

        return_minutes = time_matrix[node][end_node] if end_node is not None else 0
        if (
            violates_closing or violates_day_end or violates_daily_limit
            or end + return_minutes > min(day_end_minute, day_start_minute + daily_time_limit)
        ):
            overflow_indices.append(idx)
            # Failed POI does not advance time or location.
            continue

        timeline.append({
            **attraction_to_dict(attraction),
            "distanceFromPreviousKm": round(leg_distance, 2),
            "travelTimeFromPreviousMinutes": round(leg_travel, 2),
            "arrivalTime": minutes_to_hhmm(arrival),
            "waitMinutes": round(wait, 2),
            "startTime": minutes_to_hhmm(start),
            "endTime": minutes_to_hhmm(end),
        })

        scheduled_indices.append(idx)

        total_distance += leg_distance
        total_travel += leg_travel
        total_wait += wait

        current_time = end
        current_node = node

    if timeline and end_node is not None:
        total_distance += distance_matrix[current_node][end_node]
        total_travel += time_matrix[current_node][end_node]
        current_time += time_matrix[current_node][end_node]

    return {
        "timeline": timeline,
        "scheduledIndices": scheduled_indices,
        "overflowIndices": overflow_indices,
        "totalDistanceKm": total_distance,
        "totalTravelMinutes": total_travel,
        "totalWaitMinutes": total_wait,
        "elapsedMinutes": max(
            0.0,
            current_time - day_start_minute,
        ),
    }


# ============================================================
# 9. FEASIBILITY CHECK
# ============================================================

def is_route_feasible(
    route: List[int],
    attractions: List[Attraction],
    distance_matrix: List[List[float]],
    time_matrix: List[List[float]],
    day_start_minute: int,
    daily_time_limit: int,
    day_end_minute: int,
    start_node: int = 0,
    end_node: Optional[int] = None,
    weekday: Optional[int] = None,
) -> bool:
    simulation = simulate_route(
        route,
        attractions,
        distance_matrix,
        time_matrix,
        day_start_minute,
        daily_time_limit,
        day_end_minute,
        start_node,
        end_node,
        weekday,
    )

    return (
        len(
            simulation[
                "overflowIndices"
            ]
        )
        == 0
    )


# ============================================================
# 10. MINIMUM-COST INSERTION
#
# Concept:
# - greedy insertion
# - local optimization
# - route repair
#
# For A -> B and candidate X:
#
# delta =
# w(A, X) + w(X, B) - w(A, B)
# ============================================================

def insertion_delta(
    route: List[int],
    insert_idx: int,
    position: int,
    distance_matrix: List[List[float]],
    start_node: int = 0,
) -> float:
    x_node = insert_idx + 1

    if not route:
        if start_node == -1:
            return 0.0
        return distance_matrix[start_node][x_node]

    # Unanchored local day: inserting at the front makes X
    # the new local first POI, with no inbound-origin edge.
    if start_node == -1 and position == 0:
        next_node = route[0] + 1
        return distance_matrix[x_node][next_node]

    previous_node = (
        start_node
        if position == 0
        else route[position - 1] + 1
    )

    if position < len(route):
        next_node = route[position] + 1

        return (
            distance_matrix[previous_node][x_node]
            + distance_matrix[x_node][next_node]
            - distance_matrix[previous_node][next_node]
        )

    return distance_matrix[previous_node][x_node]


def repair_overflow(
    routes: List[List[int]],
    overflow_indices: List[int],
    attractions: List[Attraction],
    distance_matrix: List[List[float]],
    time_matrix: List[List[float]],
    day_start_minute: int,
    daily_time_limit: int,
    day_end_minute: int,
    separate_transfer: bool = False,
    hotel_node: Optional[int] = None,
    start_weekday: Optional[int] = None,
) -> Tuple[
    List[List[int]],
    List[int]
]:
    repaired_routes = [route[:] for route in routes]
    unscheduled = []

    unique_overflow = list(
        dict.fromkeys(overflow_indices)
    )

    for idx in unique_overflow:
        best_choice = None
        best_delta = float("inf")

        for day_idx, route in enumerate(repaired_routes):
            route_start_node = get_day_start_node(day_idx, separate_transfer, hotel_node)

            for position in range(len(route) + 1):
                candidate_route = (
                    route[:position]
                    + [idx]
                    + route[position:]
                )

                if not is_route_feasible(
                    candidate_route,
                    attractions,
                    distance_matrix,
                    time_matrix,
                    day_start_minute,
                    daily_time_limit,
                    day_end_minute,
                    start_node=route_start_node, end_node=hotel_node,
                    weekday=(start_weekday + day_idx) % 7 if start_weekday is not None else None,
                ):
                    continue

                delta = insertion_delta(
                    route,
                    idx,
                    position,
                    distance_matrix,
                    start_node=route_start_node,
                )

                if delta < best_delta:
                    best_delta = delta
                    best_choice = (
                        day_idx,
                        candidate_route,
                    )

        if best_choice is None:
            unscheduled.append(idx)
            continue

        day_idx, candidate_route = best_choice
        repaired_routes[day_idx] = candidate_route

    return repaired_routes, unscheduled


# ============================================================
# 11. ROUTE OPTIMIZATION PIPELINE
# ============================================================
def choose_cluster_medoid(
    cluster: List[int],
    distance_matrix: List[List[float]],
) -> Optional[int]:
    if not cluster:
        return None

    return min(
        cluster,
        key=lambda idx: sum(
            distance_matrix[idx + 1][other + 1]
            for other in cluster
            if other != idx
        ),
    )


def get_day_start_node(day_index: int, separate_transfer: bool = False, hotel_node: Optional[int] = None) -> int:
    # Every sightseeing day uses the same configured local base: accommodation
    # when present, otherwise the destination center. Intercity travel stays
    # outside the day-wise sightseeing plan.
    return 0


def refine_geographic_clusters(clusters, attractions, distance_matrix, daily_limit):
    """Improve geographic compactness while keeping daily load a soft preference."""
    from functools import lru_cache

    groups = [tuple(sorted(group)) for group in clusters if group]
    n = len(attractions)
    if not groups:
        return clusters
    @lru_cache(maxsize=16384)
    def group_cost(group):
        if not group:
            return 0.0
        return min(
            sum((distance_matrix[i + 1][j + 1] + distance_matrix[j + 1][i + 1]) / 2
                for j in group)
            for i in group
        )

    # Bound local search work for unusually large selections.
    if n <= 80:
        for _ in range(8):
            best_delta, best = -EPS, None
            for a in range(len(groups)):
                for b in range(a + 1, len(groups)):
                    left, right = groups[a], groups[b]
                    old = group_cost(left) + group_cost(right)

                    def consider(new_left, new_right):
                        nonlocal best_delta, best
                        delta = group_cost(new_left) + group_cost(new_right) - old
                        if delta < best_delta:
                            best_delta, best = delta, (a, b, new_left, new_right)

                    for i in left:
                        if len(left) > 1:
                            consider(tuple(x for x in left if x != i), tuple(sorted((*right, i))))
                        for j in right:
                            consider(tuple(sorted((*[x for x in left if x != i], j))),
                                     tuple(sorted((*[x for x in right if x != j], i))))
                    if len(right) > 1:
                        for j in right:
                            consider(tuple(sorted((*left, j))), tuple(x for x in right if x != j))
            if best is None:
                break
            a, b, new_left, new_right = best
            groups[a], groups[b] = new_left, new_right

    # Later days have no known hotel location. Order groups by their medoids.
    remaining, ordered, current_node = list(groups), [], 0
    while remaining:
        medoids = [
            min(group, key=lambda i: (
                sum(distance_matrix[i + 1][j + 1] + distance_matrix[j + 1][i + 1]
                    for j in group), i
            ))
            for group in remaining
        ]
        index = min(range(len(remaining)), key=lambda k: (
            distance_matrix[current_node][medoids[k] + 1], remaining[k]
        ))
        current_node = medoids[index] + 1
        ordered.append(list(remaining.pop(index)))
    return ordered + [[] for _ in range(len(clusters) - len(ordered))]


def optimize_day_routes(
    clusters, distance_matrix, time_matrix, attractions,
    day_start_minute, daily_limit, day_end_minute, separate_transfer=False, hotel_node=None, start_weekday=None
):
    """Try deterministic open paths, preferring feasible visits before distance."""
    optimized_routes, diagnostics = [], []
    for day_idx, cluster in enumerate(clusters):
        start_node = get_day_start_node(day_idx, separate_transfer, hotel_node)
        if not cluster:
            optimized_routes.append([])
            diagnostics.append({
                "initialDistanceKm": 0.0, "optimizedDistanceKm": 0.0,
                "improvementKm": 0.0, "improvementPercent": 0.0,
                "startNode": start_node, "startStrategy": "hotel" if hotel_node is not None else ("trip-origin" if start_node == 0 else "local-start"),
                "firstPoiIndex": None,
            })
            continue
        members = sorted(cluster)
        medoid = choose_cluster_medoid(members, distance_matrix)
        first_choices = [medoid] + members if start_node == -1 else [None]
        first_choices = list(dict.fromkeys(first_choices))[:10]
        candidates = []
        for first in first_choices:
            initial = nearest_neighbor_route(members, distance_matrix, start_node=start_node, first_poi=first)
            candidates.append(initial)
            candidates.append(two_opt(initial, distance_matrix, start_node=start_node, max_passes=8))
            if start_node == -1:
                candidates.append(list(reversed(initial)))
        candidates.append(sorted(members, key=lambda i: (
            parse_hhmm(attractions[i].closing_time) if parse_hhmm(attractions[i].closing_time) is not None else 1440, i
        )))
        baseline = candidates[0]

        def quality(route):
            simulation = simulate_route(
                route, attractions, distance_matrix, time_matrix,
                day_start_minute, daily_limit, day_end_minute, start_node=start_node, end_node=None,
                weekday=(start_weekday + day_idx) % 7 if start_weekday is not None else None,
            )
            return (-len(simulation["scheduledIndices"]),
                    round(route_distance(route, distance_matrix, start_node), 8), tuple(route))

        route = min(candidates, key=quality)
        initial_distance = route_distance(baseline, distance_matrix, start_node)
        optimized_distance = route_distance(route, distance_matrix, start_node)
        improvement = max(0.0, initial_distance - optimized_distance)
        optimized_routes.append(route)
        diagnostics.append({
            "initialDistanceKm": round(initial_distance, 2),
            "optimizedDistanceKm": round(optimized_distance, 2),
            "improvementKm": round(improvement, 2),
            "improvementPercent": round(100 * improvement / initial_distance, 2) if initial_distance > EPS else 0.0,
            "startNode": start_node,
            "startStrategy": "hotel" if hotel_node is not None else ("trip-origin" if start_node == 0 else "local-start"),
            "firstPoiIndex": route[0] if route else None,
        })
    return optimized_routes, diagnostics


# ============================================================
# 12. API ENDPOINT
# ============================================================

@app.get("/health")
async def health():
    return {
        "success": True,
        "service":
            "TripMitra DSA Route Engine",

        "version": "2.0.0",

        "algorithms": [
            "weighted travel graph",
            "capacity-aware greedy partition",
            "nearest-neighbor TSP",
            "2-opt local search",
            "sequential scheduling",
            "minimum-cost insertion repair",
        ],
    }


@app.post("/reorder-day")
async def reorder_day(payload: ReorderDayRequest):
    """Reorder only the existing stops for one itinerary day from a new address."""
    api_key = os.getenv("GEOAPIFY_API_KEY", "")
    if not api_key and not payload.static_pune_demo:
        raise HTTPException(status_code=503, detail="Geoapify routing is not configured.")
    mode = payload.local_mode if payload.local_mode in ("drive", "walk", "bicycle") else "drive"
    stops = [stop.model_dump() for stop in payload.stops]
    if any(not str(stop.get("stop_id") or "").strip() for stop in stops):
        raise HTTPException(status_code=422, detail="Every day stop needs its saved activity ID.")
    if len({str(stop["stop_id"]) for stop in stops}) != len(stops):
        raise HTTPException(status_code=422, detail="Day stop IDs must be unique.")

    points = [(payload.start_latitude, payload.start_longitude)] + [
        (float(stop["latitude"]), float(stop["longitude"])) for stop in stops
    ]
    if payload.static_pune_demo:
        distances, durations, matrix_diagnostics = await build_travel_matrix(
            stops, payload.start_latitude, payload.start_longitude, mode, True,
        )
    else:
        matrices, matrix_status = await geoapify_matrix(points, api_key, mode=mode, max_cells=2500)
        if matrices is None:
            # Keep every coordinate-backed selected stop routable during a
            # provider outage. This fallback is intentionally labeled as a
            # straight-line estimate; it must never be presented as road data.
            speed_kmh = {"drive": 22.0, "walk": 4.5, "bicycle": 14.0}[mode]
            distances = [[0.0] * len(points) for _ in points]
            durations = [[0.0] * len(points) for _ in points]
            for i, (lat_a, lon_a) in enumerate(points):
                for j, (lat_b, lon_b) in enumerate(points):
                    if i == j:
                        continue
                    estimate_km = haversine_distance(lat_a, lon_a, lat_b, lon_b)
                    distances[i][j] = estimate_km
                    durations[i][j] = estimate_km / speed_kmh * 60.0
            matrix_diagnostics = {
                "provider": "tripmitra_haversine_estimate",
                "status": matrix_status,
                "fallbackUsed": True,
                "mode": mode,
                "distanceBasis": "straight_line_estimate",
                "liveTraffic": False,
            }
        else:
            distances, durations = matrices
            matrix_diagnostics = {
                "provider": "geoapify", "status": matrix_status,
                "fallbackUsed": False, "mode": mode, "liveTraffic": False,
            }
    order = nearest_neighbor_route(list(range(len(stops))), durations, start_node=0)
    order = two_opt(order, distances, start_node=0, max_passes=25)

    ordered, previous, total_distance, total_minutes = [], 0, 0.0, 0.0
    for sequence, index in enumerate(order, start=1):
        stop = stops[index]
        node = index + 1
        leg_distance = float(distances[previous][node])
        leg_minutes = float(durations[previous][node])
        ordered.append({
            "stopId": str(stop["stop_id"]), "name": stop["name"],
            "latitude": float(stop["latitude"]), "longitude": float(stop["longitude"]),
            "formatted": stop.get("formatted") or "", "sequence": sequence,
            "estimatedDurationMinutes": max(15, min(480, int(stop.get("estimated_duration", 60) or 60))),
            "legDistanceKm": round(leg_distance, 2),
            "legTravelMinutes": int(math.ceil(leg_minutes)),
        })
        total_distance += leg_distance
        total_minutes += leg_minutes
        previous = node

    geometry = None if payload.static_pune_demo or matrix_diagnostics.get("fallbackUsed") else await geoapify_route_geometry(points=[(payload.start_latitude, payload.start_longitude)] + [
        (stop["latitude"], stop["longitude"]) for stop in ordered
    ], api_key=api_key, mode=mode)
    if not payload.static_pune_demo and not matrix_diagnostics.get("fallbackUsed") and geometry is None and len(ordered) > 1:
        raise HTTPException(status_code=503, detail="Geoapify could not return road geometry. The saved day was not changed.")

    return {"success": True, "route": {
        "start": {"latitude": payload.start_latitude, "longitude": payload.start_longitude, "label": payload.start_label},
        "stops": ordered, "geometry": geometry,
        "distanceKm": round(total_distance, 2),
        "drivingMinutes": int(math.ceil(total_minutes)),
        "matrix": matrix_diagnostics,
        "algorithm": "nearest_neighbor_2opt", "exact": False,
    }}


@app.post("/generate-plan")
async def generate_plan(
    payload: TripRequest
):
    # Canonical order makes tie-breaking independent of selection order.
    attractions = sorted(payload.attractions, key=lambda a: (
        a.name.casefold(), a.latitude, a.longitude, a.model_dump_json()
    ))

    if not attractions:
        raise HTTPException(
            status_code=400,
            detail=(
                "At least one attraction "
                "is required."
            ),
        )

    # --------------------------------------------------------
    # A. VALIDATE DAY WINDOW
    # --------------------------------------------------------

    day_start_minute = parse_hhmm(
        payload.day_start_time
    )

    day_end_minute = parse_hhmm(
        payload.day_end_time
    )

    if (
        day_start_minute is None
        or day_end_minute is None
        or day_end_minute
        <= day_start_minute
    ):
        raise HTTPException(
            status_code=400,
            detail=(
                "Invalid day start/end time."
            ),
        )

    physical_window = (
        day_end_minute
        - day_start_minute
    )

    effective_daily_limit = min(
        payload.daily_time_limit,
        physical_window,
    )

    # With no departure or transport booking, a long intercity journey
    # cannot be placed reliably inside the sightseeing window.
    separate_transfer = False
    if payload.destination_latitude is not None and payload.destination_longitude is not None:
        separate_transfer = haversine_distance(
            payload.start_latitude, payload.start_longitude,
            payload.destination_latitude, payload.destination_longitude,
        ) >= 50.0

    # --------------------------------------------------------
    # B. BUILD WEIGHTED GRAPH
    # --------------------------------------------------------

    start_weekday = payload.trip_start_date.weekday() if payload.trip_start_date else None
    hotel_node = None
    matrix_lat = payload.destination_latitude if payload.destination_latitude is not None else payload.start_latitude
    matrix_lon = payload.destination_longitude if payload.destination_longitude is not None else payload.start_longitude
    if payload.hotel_latitude is not None and payload.hotel_longitude is not None:
        hotel_node = 0
        matrix_lat, matrix_lon = payload.hotel_latitude, payload.hotel_longitude

    (
        distance_matrix, time_matrix, matrix_diagnostics,
    ) = await build_travel_matrix(
        attractions, matrix_lat, matrix_lon, payload.local_mode, payload.static_pune_demo,
    )

    # --------------------------------------------------------
    # C. GROUP PLACES BY DAY AND ORDER EACH DAY LOCALLY
    # --------------------------------------------------------

    route_planner_status = "local_algorithm"
    clusters = capacity_aware_partition(
        attractions,
        payload.total_days,
        effective_daily_limit,
        day_start_minute,
        day_end_minute,
        distance_matrix,
    )
    clusters = refine_geographic_clusters(
        clusters, attractions, distance_matrix, effective_daily_limit
    )
    optimized_routes, route_diagnostics = optimize_day_routes(
        clusters, distance_matrix, time_matrix, attractions,
        day_start_minute, effective_daily_limit, day_end_minute, False, hotel_node, start_weekday,
    )

    route_planner_diagnostics = {
        "provider": "tripmitra_daywise_optimizer",
        "status": route_planner_status,
        "selectedPlaces": len(attractions),
        "assignedPlaces": sum(map(len, optimized_routes)),
        "openingHoursValidatedLocally": True,
    }

    def evaluate_day(day, route):
        simulation = simulate_route(
            route, attractions, distance_matrix, time_matrix,
            day_start_minute, effective_daily_limit, day_end_minute,
            start_node=get_day_start_node(day, separate_transfer, hotel_node), end_node=None,
            weekday=(start_weekday + day) % 7 if start_weekday is not None else None,
        )
        return (len(simulation["scheduledIndices"]), simulation["totalTravelMinutes"],
                simulation["totalDistanceKm"], simulation["totalWaitMinutes"], simulation["elapsedMinutes"])

    baseline_stats = [evaluate_day(day, route) for day, route in enumerate(optimized_routes)]
    baseline_routes = [route[:] for route in optimized_routes]
    optimized_routes, joint_diagnostics = improve_across_days(optimized_routes, evaluate_day, distance_matrix)

    # --------------------------------------------------------
    # E. HARD SEQUENTIAL SCHEDULING
    #
    # Invalid activities become overflow.
    # --------------------------------------------------------

    feasible_routes = []
    all_overflow = []

    first_pass_simulations = []

    for day_idx, route in enumerate(
        optimized_routes
    ):
        start_node = get_day_start_node(day_idx, separate_transfer, hotel_node)

        simulation = simulate_route(
            route,
            attractions,
            distance_matrix,
            time_matrix,
            day_start_minute,
            effective_daily_limit,
            day_end_minute,
            start_node=start_node, end_node=None,
            weekday=(start_weekday + day_idx) % 7 if start_weekday is not None else None,
        )

        feasible_routes.append(
            simulation["scheduledIndices"]
        )

        all_overflow.extend(
            simulation["overflowIndices"]
        )

        first_pass_simulations.append(
            simulation
        )

    # --------------------------------------------------------
    # F. MINIMUM-COST INSERTION REPAIR
    # --------------------------------------------------------

    (
        repaired_routes,
        unscheduled_indices,
    ) = repair_overflow(
        feasible_routes,
        all_overflow,
        attractions,
        distance_matrix,
        time_matrix,
        day_start_minute,
        effective_daily_limit,
        day_end_minute,
        separate_transfer, None, start_weekday,
    )

    # --------------------------------------------------------
    # G. FINAL SEQUENTIAL TIMELINES
    # --------------------------------------------------------

    days = []

    scheduled_global = set()

    total_distance = 0.0
    total_travel = 0.0
    total_wait = 0.0

    for day_idx in range(
        payload.total_days
    ):
        route = repaired_routes[day_idx]

        start_node = get_day_start_node(day_idx, separate_transfer, hotel_node)

        final_simulation = simulate_route(
            route,
            attractions,
            distance_matrix,
            time_matrix,
            day_start_minute,
            effective_daily_limit,
            day_end_minute,
            start_node=start_node, end_node=None,
            weekday=(start_weekday + day_idx) % 7 if start_weekday is not None else None,
        )

        # Defensive check.
        # Repair should already guarantee
        # feasibility.
        if final_simulation[
            "overflowIndices"
        ]:
            for idx in final_simulation[
                "overflowIndices"
            ]:
                if (
                    idx
                    not in unscheduled_indices
                ):
                    unscheduled_indices.append(
                        idx
                    )

        final_route = (
            final_simulation[
                "timeline"
            ]
        )

        for idx in final_simulation[
            "scheduledIndices"
        ]:
            scheduled_global.add(idx)

        total_distance += (
            final_simulation[
                "totalDistanceKm"
            ]
        )

        total_travel += (
            final_simulation[
                "totalTravelMinutes"
            ]
        )

        total_wait += (
            final_simulation[
                "totalWaitMinutes"
            ]
        )

        comparable_day = set(route) == set(baseline_routes[day_idx]) and len(final_route) == len(route)
        before = baseline_stats[day_idx][2] if comparable_day else final_simulation["totalDistanceKm"]
        after = final_simulation["totalDistanceKm"]
        saved = max(0.0, before - after) if comparable_day else 0.0
        diagnostic = {
            "startNode": start_node,
            "startStrategy": "hotel" if hotel_node is not None else ("trip-origin" if start_node == 0 else "local-start"),
            "firstPoiIndex": final_simulation["scheduledIndices"][0] if final_route else None,
            "initialDistanceKm": round(before, 2), "optimizedDistanceKm": round(after, 2),
            "improvementKm": round(saved, 2),
            "improvementPercent": round(100 * saved / before, 2) if before > EPS else 0.0,
            "comparisonAvailable": comparable_day,
        }

        days.append({
            "dayNumber":
                day_idx + 1,

            "route":
                final_route,

            "metrics": {
                **route_quality(final_simulation["scheduledIndices"], distance_matrix, [a.name for a in attractions]),
                "places":
                    len(final_route),

                "distanceKm":
                    round(
                        final_simulation[
                            "totalDistanceKm"
                        ],
                        2,
                    ),

                "travelMinutes":
                    round(
                        final_simulation[
                            "totalTravelMinutes"
                        ],
                        2,
                    ),

                "waitMinutes":
                    round(
                        final_simulation[
                            "totalWaitMinutes"
                        ],
                        2,
                    ),

                "elapsedMinutes":
                    round(
                        final_simulation[
                            "elapsedMinutes"
                        ],
                        2,
                    ),

                **diagnostic,
            },
        })

    # Fetch a road-following geometry for each scheduled day after its stop
    # order is settled. If geometry is unavailable, retain the itinerary and
    # let the UI show stop markers without drawing an estimated straight line.
    route_api_key = os.getenv("GEOAPIFY_API_KEY", "")
    geometry_limit = asyncio.Semaphore(3)
    async def add_day_geometry(day):
        route_points = [(matrix_lat, matrix_lon)] + [
            (float(place["latitude"]), float(place["longitude"])) for place in day["route"]
        ]
        if payload.static_pune_demo:
            day["routeGeometry"] = None
        else:
            async with geometry_limit:
                day["routeGeometry"] = await geoapify_route_geometry(route_points, route_api_key, mode=payload.local_mode)
        day["routeStart"] = {
            "latitude": matrix_lat,
            "longitude": matrix_lon,
            "label": payload.hotel_address if payload.hotel_latitude is not None and payload.hotel_longitude is not None
                else "Destination center",
        }
    await asyncio.gather(*(add_day_geometry(day) for day in days))

    # --------------------------------------------------------
    # H. EXPLICIT UNSCHEDULED REPORT
    # --------------------------------------------------------

    # Anything not scheduled is unscheduled.
    for idx in range(
        len(attractions)
    ):
        if idx not in scheduled_global:
            if idx not in unscheduled_indices:
                unscheduled_indices.append(
                    idx
                )

    unscheduled_indices = list(
        dict.fromkeys(
            unscheduled_indices
        )
    )

    unscheduled_places = [
        {
            **attraction_to_dict(
                attractions[idx]
            ),

            "reason":
                (
                    "Could not fit within "
                    "daily time, opening, "
                    "closing, and travel "
                    "constraints."
                ),
        }
        for idx in unscheduled_indices
    ]

    # --------------------------------------------------------
    # I. OPTIMIZATION SUMMARY
    # --------------------------------------------------------

    selected_count = len(
        attractions
    )

    scheduled_count = len(
        scheduled_global
    )

    comparison_available = sum(x[0] for x in baseline_stats) == selected_count and scheduled_count == selected_count
    optimized_distance_total = total_distance
    initial_distance_total = sum(x[2] for x in baseline_stats) if comparison_available else total_distance

    distance_improvement = max(
        0.0,
        initial_distance_total
        - optimized_distance_total,
    )

    improvement_percent = (
        distance_improvement
        / initial_distance_total
        * 100.0
        if initial_distance_total > EPS
        else 0.0
    )

    return {
        "success": True,

        "days": days,

        "tripSummary": {
            "comparisonAvailable": comparison_available,
            "intercityTransferSeparate": separate_transfer,
            "hotelAnchored": hotel_node is not None,
            "selectedPlaces":
                selected_count,

            "scheduledPlaces":
                scheduled_count,

            "unscheduledPlaces":
                len(
                    unscheduled_places
                ),

            "totalDistanceKm":
                round(
                    total_distance,
                    2,
                ),

            "totalTravelMinutes":
                round(
                    total_travel,
                    2,
                ),

            "totalWaitMinutes":
                round(
                    total_wait,
                    2,
                ),

            "initialRouteDistanceKm":
                round(
                    initial_distance_total,
                    2,
                ),

            "optimizedRouteDistanceKm":
                round(
                    optimized_distance_total,
                    2,
                ),

            "distanceReducedKm":
                round(
                    distance_improvement,
                    2,
                ),

            "improvementPercent":
                round(
                    improvement_percent,
                    2,
                ),
        },

        "unscheduledPlaces":
            unscheduled_places,

        "optimization": {
            "matrix":
                matrix_diagnostics,
            "planner": route_planner_diagnostics,
            "jointSearch": joint_diagnostics,
            "quality": {
                "matrixProvider": matrix_diagnostics.get("provider"),
                "matrixStatus": matrix_diagnostics.get("status", matrix_diagnostics.get("geoapifyStatus")),
                "itineraryProvider": route_planner_diagnostics["provider"],
                "itineraryPlannerStatus": route_planner_status,
                "searchLimited": joint_diagnostics["limited"],
                "evaluations": joint_diagnostics["evaluations"],
                "comparisonAvailable": comparison_available,
                "initialDistanceKm": round(initial_distance_total, 2),
                "finalDistanceKm": round(total_distance, 2),
                "days": [{"dayNumber": day["dayNumber"], **{
                    key: day["metrics"][key] for key in (
                        "distanceKm", "travelMinutes", "diameterKm", "maxLocalLegKm",
                        "detourAboveTreeKm", "longLegs"
                    )
                }} for day in days],
            },

            "algorithms": [
                {
                    "name": "Joint Multi-Day Local Search",
                    "purpose": "Improve day assignments and stop order using travel and feasibility costs.",
                },
                {
                    "name":
                        "Weighted Travel Graph",

                    "purpose":
                        (
                            "Model POIs as nodes "
                            "and travel costs "
                            "as weighted edges."
                        ),
                },
                {
                    "name":
                        "Capacity-Aware Greedy Partition",

                    "purpose":
                        (
                            "Distribute POIs "
                            "across trip days."
                        ),
                },
                {
                    "name":
                        "Nearest-Neighbor TSP",

                    "purpose":
                        (
                            "Construct initial "
                            "daily routes."
                        ),
                },
                {
                    "name":
                        "2-Opt Local Search",

                    "purpose":
                        (
                            "Improve daily route "
                            "distance."
                        ),
                },
                {
                    "name":
                        "Sequential Scheduling",

                    "purpose":
                        (
                            "Guarantee "
                            "non-overlapping "
                            "activity times."
                        ),
                },
                {
                    "name":
                        "Minimum-Cost Insertion",

                    "purpose":
                        (
                            "Repair overflow POIs "
                            "at the cheapest "
                            "feasible position."
                        ),
                },
            ],
        },
    }
