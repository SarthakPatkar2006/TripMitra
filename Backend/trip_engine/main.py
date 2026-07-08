
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field
from typing import List, Optional, Tuple, Dict, Any
import math
import os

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
    os.getenv("ROAD_MATRIX_ENABLED", "true")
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
    max_budget: float = 0.0
    interests: List[str] = Field(
        default_factory=list
    )


class Attraction(BaseModel):
    name: str

    category: Optional[str] = None
    categories: List[str] = Field(
        default_factory=list
    )

    average_cost: float = 0.0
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


class TripRequest(BaseModel):
    preferences: UserPreferences

    attractions: List[Attraction]

    start_latitude: float
    start_longitude: float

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

        "average_cost":
            attraction.average_cost,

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
):
    osrm_result = await build_osrm_matrix(
        attractions,
        start_latitude,
        start_longitude,
    )

    if osrm_result is not None:
        distance_matrix, time_matrix = (
            osrm_result
        )

        return (
            distance_matrix,
            time_matrix,
            {
                "provider": "osrm",
                "fallbackUsed": False,
            },
        )

    distance_matrix, time_matrix = (
        build_haversine_matrix(
            attractions,
            start_latitude,
            start_longitude,
        )
    )

    return (
        distance_matrix,
        time_matrix,
        {
            "provider": "haversine",
            "fallbackUsed": True,
        },
    )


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


def capacity_aware_partition(
    attractions: List[Attraction],
    total_days: int,
    daily_time_limit: int,
    day_start_minute: int,
    day_end_minute: int,
) -> List[List[int]]:
    """
    Geography-first capacitated partitioning with
    minimum-load rebalancing.

    Phase 1:
      - farthest-first geographic seeds
      - medoid-based geographic assignment
      - soft duration-capacity penalty

    Phase 2:
      - detect underfilled days
      - move the lowest-cost POI from donor days
      - preserve approximate capacity
      - penalize geographic damage

    This keeps geographic compactness as the primary objective
    while avoiding 4/1/2/4-style day-load imbalance.
    """

    if total_days <= 0:
        return []

    if not attractions:
        return [[] for _ in range(total_days)]

    n = len(attractions)
    active_days = min(total_days, n)

    day_window = max(
        1,
        day_end_minute - day_start_minute,
    )

    capacity = max(
        1,
        min(
            daily_time_limit,
            day_window,
        ),
    )

    durations = [
        max(1, int(a.estimated_duration))
        for a in attractions
    ]

    def geo_distance(i: int, j: int) -> float:
        return haversine_distance(
            attractions[i].latitude,
            attractions[i].longitude,
            attractions[j].latitude,
            attractions[j].longitude,
        )

    def cluster_medoid(cluster: List[int]) -> int:
        if not cluster:
            raise ValueError(
                "Cannot compute medoid of empty cluster."
            )

        if len(cluster) == 1:
            return cluster[0]

        return min(
            cluster,
            key=lambda candidate: sum(
                geo_distance(candidate, other)
                for other in cluster
                if other != candidate
            ),
        )

    # --------------------------------------------------------
    # Phase 1A: farthest-first geographic seeding
    # --------------------------------------------------------
    mean_lat = sum(
        a.latitude for a in attractions
    ) / n

    mean_lon = sum(
        a.longitude for a in attractions
    ) / n

    first_seed = min(
        range(n),
        key=lambda i: haversine_distance(
            attractions[i].latitude,
            attractions[i].longitude,
            mean_lat,
            mean_lon,
        ),
    )

    seeds = [first_seed]

    while len(seeds) < active_days:
        next_seed = max(
            (
                i
                for i in range(n)
                if i not in seeds
            ),
            key=lambda i: min(
                geo_distance(i, seed)
                for seed in seeds
            ),
        )

        seeds.append(next_seed)

    clusters = [
        [seed]
        for seed in seeds
    ]

    loads = [
        durations[seed]
        for seed in seeds
    ]

    unassigned = [
        i
        for i in range(n)
        if i not in seeds
    ]

    # Remote POIs are harder to place, so assign them first.
    unassigned.sort(
        key=lambda i: min(
            geo_distance(i, seed)
            for seed in seeds
        ),
        reverse=True,
    )

    # --------------------------------------------------------
    # Phase 1B: geography-first capacitated assignment
    # --------------------------------------------------------
    for idx in unassigned:
        best_day = None
        best_score = float("inf")

        for day_idx, cluster in enumerate(clusters):
            medoid = cluster_medoid(cluster)

            geographic_cost = geo_distance(
                idx,
                medoid,
            )

            projected_load = (
                loads[day_idx]
                + durations[idx]
            )

            overload = max(
                0,
                projected_load - capacity,
            )

            overload_ratio = (
                overload / capacity
            )

            load_ratio = (
                projected_load / capacity
            )

            score = (
                geographic_cost
                + 35.0 * overload_ratio
                + 2.0 * load_ratio
            )

            if score < best_score:
                best_score = score
                best_day = day_idx

        clusters[best_day].append(idx)
        loads[best_day] += durations[idx]

    # --------------------------------------------------------
    # Phase 1C: limited geographic relocation refinement
    # --------------------------------------------------------
    changed = True
    passes = 0
    max_passes = 2

    while changed and passes < max_passes:
        changed = False
        passes += 1

        for source_day in range(active_days):
            if len(clusters[source_day]) <= 1:
                continue

            for idx in clusters[source_day][:]:
                source_without = [
                    x
                    for x in clusters[source_day]
                    if x != idx
                ]

                if not source_without:
                    continue

                source_medoid = cluster_medoid(
                    source_without
                )

                current_cost = geo_distance(
                    idx,
                    source_medoid,
                )

                best_target = None
                best_gain = 0.0

                for target_day in range(active_days):
                    if target_day == source_day:
                        continue

                    target_medoid = cluster_medoid(
                        clusters[target_day]
                    )

                    target_cost = geo_distance(
                        idx,
                        target_medoid,
                    )

                    projected_target_load = (
                        loads[target_day]
                        + durations[idx]
                    )

                    overload = max(
                        0,
                        projected_target_load
                        - capacity,
                    )

                    overload_penalty = (
                        35.0
                        * overload
                        / capacity
                    )

                    gain = (
                        current_cost
                        - target_cost
                        - overload_penalty
                    )

                    if gain > best_gain + EPS:
                        best_gain = gain
                        best_target = target_day

                if best_target is not None:
                    clusters[source_day].remove(idx)
                    clusters[best_target].append(idx)

                    loads[source_day] -= durations[idx]
                    loads[best_target] += durations[idx]

                    changed = True
                    break

            if changed:
                break

    # --------------------------------------------------------
    # Phase 2: minimum-load rebalance
    # --------------------------------------------------------
    # Count-based target prevents single-POI days when enough
    # POIs exist. Duration target prevents extremely empty days.
    target_count = max(
        1,
        n // active_days,
    )

    min_count = max(
        1,
        target_count - 1,
    )

    average_duration_load = (
        sum(durations) / active_days
    )

    min_duration_load = min(
        capacity,
        0.55 * average_duration_load,
    )

    def is_underfilled(day_idx: int) -> bool:
        return (
            len(clusters[day_idx]) < min_count
            or loads[day_idx] < min_duration_load
        )

    max_rebalance_moves = n
    moves = 0

    while moves < max_rebalance_moves:
        underfilled_days = [
            day_idx
            for day_idx in range(active_days)
            if is_underfilled(day_idx)
        ]

        if not underfilled_days:
            break

        # Most underfilled day first.
        target_day = min(
            underfilled_days,
            key=lambda day_idx: (
                len(clusters[day_idx]),
                loads[day_idx],
            ),
        )

        target_medoid = cluster_medoid(
            clusters[target_day]
        )

        best_move = None
        best_move_score = float("inf")

        for source_day in range(active_days):
            if source_day == target_day:
                continue

            # Never empty a donor day.
            if len(clusters[source_day]) <= 1:
                continue

            # Prefer donors that are above the useful minimum.
            donor_can_spare_by_count = (
                len(clusters[source_day]) > min_count
            )

            donor_can_spare_by_load = (
                loads[source_day]
                - min(durations[idx] for idx in clusters[source_day])
                >= 0.70 * min_duration_load
            )

            if not (
                donor_can_spare_by_count
                or donor_can_spare_by_load
            ):
                continue

            for idx in clusters[source_day]:
                projected_target_load = (
                    loads[target_day]
                    + durations[idx]
                )

                # Do not create severe overload merely to
                # improve count balance.
                if projected_target_load > 1.15 * capacity:
                    continue

                source_without = [
                    x
                    for x in clusters[source_day]
                    if x != idx
                ]

                if not source_without:
                    continue

                old_source_medoid = cluster_medoid(
                    clusters[source_day]
                )

                new_source_medoid = cluster_medoid(
                    source_without
                )

                # Geographic cost of placing POI into target.
                target_cost = geo_distance(
                    idx,
                    target_medoid,
                )

                # Approximate damage/benefit to donor compactness.
                old_source_cost = sum(
                    geo_distance(
                        member,
                        old_source_medoid,
                    )
                    for member in clusters[source_day]
                )

                new_source_cost = sum(
                    geo_distance(
                        member,
                        new_source_medoid,
                    )
                    for member in source_without
                )

                donor_compactness_change = (
                    new_source_cost
                    - old_source_cost
                )

                projected_overload = max(
                    0,
                    projected_target_load - capacity,
                )

                overload_penalty = (
                    40.0
                    * projected_overload
                    / capacity
                )

                # Secondary balance reward:
                # moving from a larger donor to an underfilled
                # target should beat a slightly shorter but
                # structurally worse move.
                count_balance_reward = max(
                    0,
                    len(clusters[source_day])
                    - len(clusters[target_day])
                    - 1,
                )

                move_score = (
                    target_cost
                    + max(
                        0.0,
                        donor_compactness_change,
                    )
                    + overload_penalty
                    - 2.5 * count_balance_reward
                )

                if move_score < best_move_score:
                    best_move_score = move_score
                    best_move = (
                        source_day,
                        target_day,
                        idx,
                    )

        if best_move is None:
            break

        source_day, target_day, idx = best_move

        clusters[source_day].remove(idx)
        clusters[target_day].append(idx)

        loads[source_day] -= durations[idx]
        loads[target_day] += durations[idx]

        moves += 1

    # Preserve the exact requested number of days.
    while len(clusters) < total_days:
        clusters.append([])

    return clusters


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
            key=lambda idx: time_matrix[current_node][idx + 1],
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
        if current_node == -1 and position == 0:
            leg_distance = 0.0
            leg_travel = 0.0
        else:
            leg_distance = distance_matrix[current_node][node]
            leg_travel = time_matrix[current_node][node]

        arrival = current_time + leg_travel

        opening = parse_hhmm(attraction.opening_time)
        closing = parse_hhmm(attraction.closing_time)

        start = arrival

        if opening is not None and start < opening:
            start = float(opening)

        wait = max(0.0, start - arrival)
        duration = max(1, attraction.estimated_duration)
        end = start + duration

        violates_closing = (
            closing is not None
            and end > closing
        )

        violates_day_end = end > day_end_minute

        violates_daily_limit = (
            end - day_start_minute
            > daily_time_limit
        )

        if (
            violates_closing
            or violates_day_end
            or violates_daily_limit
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
            route_start_node = get_day_start_node(day_idx)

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
                    start_node=route_start_node,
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


def get_day_start_node(
    day_index: int,
) -> int:
    # Day 1: actual trip origin (matrix node 0).
    # Day 2+: unanchored local day.
    return 0 if day_index == 0 else -1


def optimize_day_routes(
    clusters: List[List[int]],
    distance_matrix: List[List[float]],
    time_matrix: List[List[float]],
) -> Tuple[
    List[List[int]],
    List[Dict[str, Any]]
]:
    optimized_routes = []
    diagnostics = []

    for day_idx, cluster in enumerate(clusters):
        start_node = get_day_start_node(day_idx)

        if not cluster:
            optimized_routes.append([])

            diagnostics.append({
                "initialDistanceKm": 0.0,
                "optimizedDistanceKm": 0.0,
                "improvementKm": 0.0,
                "improvementPercent": 0.0,
                "startNode": start_node,
                "startStrategy": (
                    "trip-origin"
                    if day_idx == 0
                    else "cluster-medoid"
                ),
                "firstPoiIndex": None,
            })
            continue

        first_poi = None

        if day_idx > 0:
            first_poi = choose_cluster_medoid(
                cluster,
                distance_matrix,
            )

        initial_route = nearest_neighbor_route(
            cluster,
            time_matrix,
            start_node=start_node,
            first_poi=first_poi,
        )

        initial_distance = route_distance(
            initial_route,
            distance_matrix,
            start_node=start_node,
        )

        # For local days, keep the medoid fixed as the first
        # actual POI and optimize only the suffix. This avoids
        # the earlier "medoid as external node + POI" bug.
        if day_idx > 0 and len(initial_route) > 1:
            fixed_first = initial_route[0]
            suffix = initial_route[1:]

            optimized_suffix = two_opt(
                suffix,
                distance_matrix,
                start_node=fixed_first + 1,
            )

            optimized_route = [
                fixed_first,
                *optimized_suffix,
            ]
        else:
            optimized_route = two_opt(
                initial_route,
                distance_matrix,
                start_node=start_node,
            )

        optimized_distance = route_distance(
            optimized_route,
            distance_matrix,
            start_node=start_node,
        )

        improvement = max(
            0.0,
            initial_distance - optimized_distance,
        )

        improvement_percent = (
            improvement / initial_distance * 100.0
            if initial_distance > EPS
            else 0.0
        )

        optimized_routes.append(optimized_route)

        diagnostics.append({
            "initialDistanceKm": round(initial_distance, 2),
            "optimizedDistanceKm": round(optimized_distance, 2),
            "improvementKm": round(improvement, 2),
            "improvementPercent": round(
                improvement_percent,
                2,
            ),
            "startNode": start_node,
            "startStrategy": (
                "trip-origin"
                if day_idx == 0
                else "cluster-medoid"
            ),
            "firstPoiIndex": (
                optimized_route[0]
                if optimized_route
                else None
            ),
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


@app.post("/generate-plan")
async def generate_plan(
    payload: TripRequest
):
    attractions = payload.attractions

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

    # --------------------------------------------------------
    # B. BUILD WEIGHTED GRAPH
    # --------------------------------------------------------

    (
        distance_matrix,
        time_matrix,
        matrix_diagnostics,
    ) = await build_travel_matrix(
        attractions,
        payload.start_latitude,
        payload.start_longitude,
    )

    # --------------------------------------------------------
    # C. GREEDY CAPACITY-AWARE PARTITION
    # --------------------------------------------------------

    clusters = capacity_aware_partition(
        attractions,
        payload.total_days,
        effective_daily_limit,
        day_start_minute,
        day_end_minute,
    )

    # --------------------------------------------------------
    # D. NEAREST NEIGHBOR + 2-OPT
    # --------------------------------------------------------

    (
        optimized_routes,
        route_diagnostics,
    ) = optimize_day_routes(
        clusters,
        distance_matrix,
        time_matrix,
    )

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
        start_node = get_day_start_node(
            day_idx
        )

        simulation = simulate_route(
            route,
            attractions,
            distance_matrix,
            time_matrix,
            day_start_minute,
            effective_daily_limit,
            day_end_minute,
            start_node=start_node,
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

        start_node = get_day_start_node(
            day_idx
        )

        final_simulation = simulate_route(
            route,
            attractions,
            distance_matrix,
            time_matrix,
            day_start_minute,
            effective_daily_limit,
            day_end_minute,
            start_node=start_node,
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

        diagnostic = (
            route_diagnostics[day_idx]
            if day_idx
            < len(route_diagnostics)
            else {}
        )

        days.append({
            "dayNumber":
                day_idx + 1,

            "route":
                final_route,

            "metrics": {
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

    initial_distance_total = sum(
        diagnostic.get(
            "initialDistanceKm",
            0.0,
        )
        for diagnostic
        in route_diagnostics
    )

    optimized_distance_total = sum(
        diagnostic.get(
            "optimizedDistanceKm",
            0.0,
        )
        for diagnostic
        in route_diagnostics
    )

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

            "algorithms": [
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