from fastapi import FastAPI
from pydantic import BaseModel, Field
from typing import List, Optional
from collections import defaultdict
import math

app = FastAPI()

AVG_SPEED_KMH = 25.0


# ============================================================
# 1. DATA MODELS
# ============================================================

class UserPreferences(BaseModel):
    max_budget: float
    interests: List[str]


class Attraction(BaseModel):
    name: str
    category: Optional[str] = None
    categories: List[str] = Field(default_factory=list)

    average_cost: float
    estimated_duration: int
    rating: float

    has_wiki_link: bool = False
    popularity: float = 0.0

    # Ranking score is computed by Node and trusted here
    score: float = 0.0

    formatted: Optional[str] = None

    latitude: float
    longitude: float


class LockedActivity(BaseModel):
    """
    Existing itinerary activity that must survive replanning.

    activity_id is optional because Python does not persist MongoDB data.
    Node owns persistence and uses this ID after optimization.
    """
    activity_id: Optional[str] = None

    name: str

    latitude: Optional[float] = None
    longitude: Optional[float] = None

    average_cost: float = 0.0
    estimated_duration: int = 60

    category: Optional[str] = None
    categories: List[str] = Field(default_factory=list)

    formatted: Optional[str] = None


class ReplanConstraints(BaseModel):
    """
    Optional constraints.

    If absent, /generate-plan behaves like the original planner.
    """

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

    # Backward-compatible:
    # normal generation requests do not need to send this.
    constraints: Optional[ReplanConstraints] = None


# ============================================================
# 2. HELPERS
# ============================================================

def calculate_distance(lat1, lon1, lat2, lon2):
    R = 6371.0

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

    c = 2 * math.atan2(
        math.sqrt(a),
        math.sqrt(1 - a)
    )

    return R * c


def attraction_to_dict(attr: Attraction):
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
        "locked": False
    }


def locked_activity_to_dict(activity: LockedActivity):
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
        "locked": True
    }


def normalize_category(value: Optional[str]):
    if not value:
        return ""

    return value.lower().strip().replace("_", " ")


def attraction_matches_categories(
    attraction: Attraction,
    categories: List[str]
):
    if not categories:
        return False

    target_categories = {
        normalize_category(category)
        for category in categories
    }

    attraction_categories = {
        normalize_category(attraction.category)
    }

    attraction_categories.update(
        normalize_category(category)
        for category in attraction.categories
    )

    attraction_categories.discard("")

    for target in target_categories:
        for candidate in attraction_categories:
            if (
                target == candidate
                or target in candidate
                or candidate in target
            ):
                return True

    return False


def get_effective_daily_limit(
    base_limit: int,
    constraints: Optional[ReplanConstraints]
):
    if not constraints or not constraints.pace:
        return base_limit

    pace = constraints.pace.lower()

    if pace == "relaxed":
        return min(base_limit, 300)

    if pace == "packed":
        return max(base_limit, 600)

    return base_limit


def get_effective_budget(
    max_budget: float,
    constraints: Optional[ReplanConstraints]
):
    if not constraints:
        return max_budget

    multiplier = max(
        0.1,
        min(constraints.budget_multiplier, 2.0)
    )

    return max_budget * multiplier


def kmeans_clusters(
    attractions: List[Attraction],
    k: int,
    iterations: int = 15
):
    """
    Deterministic lightweight k-means over latitude/longitude.
    """

    if k <= 0 or not attractions:
        return []

    if len(attractions) <= k:
        clusters = [[a] for a in attractions]
        clusters += [
            []
            for _ in range(k - len(attractions))
        ]
        return clusters

    sorted_by_pos = sorted(
        attractions,
        key=lambda a: (
            a.latitude,
            a.longitude
        )
    )

    step = len(sorted_by_pos) / k

    centroids = [
        (
            sorted_by_pos[int(i * step)].latitude,
            sorted_by_pos[int(i * step)].longitude
        )
        for i in range(k)
    ]

    assignment = [0] * len(attractions)

    for _ in range(iterations):

        for i, attraction in enumerate(attractions):

            best_cluster = 0
            best_distance = float("inf")

            for cluster_index, (
                cluster_lat,
                cluster_lon
            ) in enumerate(centroids):

                distance = calculate_distance(
                    attraction.latitude,
                    attraction.longitude,
                    cluster_lat,
                    cluster_lon
                )

                if distance < best_distance:
                    best_distance = distance
                    best_cluster = cluster_index

            assignment[i] = best_cluster

        sums = [
            [0.0, 0.0, 0]
            for _ in range(k)
        ]

        for i, attraction in enumerate(attractions):
            cluster_index = assignment[i]

            sums[cluster_index][0] += attraction.latitude
            sums[cluster_index][1] += attraction.longitude
            sums[cluster_index][2] += 1

        centroids = [
            (
                sums[i][0] / sums[i][2],
                sums[i][1] / sums[i][2]
            )
            if sums[i][2] > 0
            else centroids[i]
            for i in range(k)
        ]

    clusters = [
        []
        for _ in range(k)
    ]

    for i, attraction in enumerate(attractions):
        clusters[assignment[i]].append(attraction)

    return clusters


# ============================================================
# 3. ENDPOINTS
# ============================================================

@app.get("/")
async def root():
    return {
        "message": "TripMitra Optimization Engine is running!"
    }


@app.post("/generate-plan")
async def generate_plan(payload: EngineRequest):

    constraints = payload.constraints

    effective_daily_limit = get_effective_daily_limit(
        payload.daily_time_limit,
        constraints
    )

    effective_budget = get_effective_budget(
        payload.preferences.max_budget,
        constraints
    )

    # --------------------------------------------------------
    # STEP A — Feasibility filtering
    # --------------------------------------------------------

    feasible = [
        attraction
        for attraction in payload.attractions
        if attraction.estimated_duration <= effective_daily_limit
    ]

    # Excluded category constraints
    if constraints and constraints.excluded_categories:
        feasible = [
            attraction
            for attraction in feasible
            if not attraction_matches_categories(
                attraction,
                constraints.excluded_categories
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
                "totalDays": payload.total_days,
                "attractionsCovered": 0,
                "totalEstimatedCost": 0,
                "tripType": trip_type,
                "replanned": constraints is not None
            },
            "days": [
                {
                    "dayNumber": day,
                    "route": []
                }
                for day in range(
                    1,
                    payload.total_days + 1
                )
            ]
        }

    # --------------------------------------------------------
    # STEP B — High-score threshold
    # --------------------------------------------------------

    scores_sorted = sorted(
        (
            attraction.score
            for attraction in feasible
        ),
        reverse=True
    )

    cutoff_index = max(
        0,
        int(len(scores_sorted) * 0.2) - 1
    )

    high_score_threshold = scores_sorted[
        cutoff_index
    ]

    # --------------------------------------------------------
    # STEP C — Budget/time setup
    # --------------------------------------------------------

    day_budget = (
        effective_budget
        / max(payload.total_days, 1)
    )

    avg_duration = max(
        15,
        sum(
            attraction.estimated_duration
            for attraction in feasible
        ) / len(feasible)
    )

    day_clusters = kmeans_clusters(
        feasible,
        payload.total_days
    )

    for cluster in day_clusters:
        cluster.sort(
            key=lambda attraction: attraction.score,
            reverse=True
        )

    remaining = list(feasible)

    itinerary = []

    trip_total_cost = 0.0

    soft_budget_cap = (
        effective_budget * 1.05
    )

    # --------------------------------------------------------
    # STEP D — Day optimization
    # --------------------------------------------------------

    for day_index in range(payload.total_days):

        day_number = day_index + 1

        daily_route = []

        time_spent_today = 0.0

        current_lat = payload.start_latitude
        current_lon = payload.start_longitude

        used_categories = defaultdict(int)

        is_target_day = (
            constraints is not None
            and constraints.target_day == day_number
        )

        # ----------------------------------------------------
        # Locked activities
        # ----------------------------------------------------

        if is_target_day:

            for locked in constraints.locked_activities:

                locked_dict = locked_activity_to_dict(
                    locked
                )

                daily_route.append(
                    locked_dict
                )

                time_spent_today += (
                    locked.estimated_duration
                )

                trip_total_cost += (
                    locked.average_cost
                )

                category_key = (
                    locked.category
                    or (
                        locked.categories[0]
                        if locked.categories
                        else "uncategorized"
                    )
                )

                used_categories[
                    category_key
                ] += 1

                if (
                    locked.latitude is not None
                    and locked.longitude is not None
                ):
                    current_lat = locked.latitude
                    current_lon = locked.longitude

        cluster_ids = (
            {
                id(attraction)
                for attraction
                in day_clusters[day_index]
            }
            if day_index < len(day_clusters)
            else set()
        )

        # ----------------------------------------------------
        # Dynamic stop count
        # ----------------------------------------------------

        max_stops_today = max(
            3,
            min(
                8,
                int(
                    effective_daily_limit
                    // avg_duration
                )
            )
        )

        if (
            is_target_day
            and constraints.max_activities is not None
        ):
            max_stops_today = max(
                len(daily_route),
                constraints.max_activities
            )

        # ----------------------------------------------------
        # Greedy constrained optimization
        # ----------------------------------------------------

        print("\n===== OPTIMIZER DAY DEBUG =====")
        print("Day number:", day_number)
        print("Is target day:", is_target_day)
        print("Effective daily limit:", effective_daily_limit)
        print("Locked time consumed:", round(time_spent_today, 2))
        print("Current position:", current_lat, current_lon)
        print("Remaining candidate count:", len(remaining))
        print("Max stops today:", max_stops_today)
        print("Soft budget cap:", round(soft_budget_cap, 2))
        print(
            "Sample candidate durations:",
            [
                {
                    "name": a.name,
                    "duration": a.estimated_duration,
                    "cost": a.average_cost,
                    "score": a.score,
                    "latitude": a.latitude,
                    "longitude": a.longitude,
                }
                for a in remaining[:10]
            ]
        )
        print("===============================\n")
        
        while (
            remaining
            and len(daily_route) < max_stops_today
        ):

            remaining_time = (
                effective_daily_limit
                - time_spent_today
            )

            if remaining_time <= 0:
                print(
                    f"[REPLAN DEBUG] Day {day_number}: "
                    "no remaining time."
                )
                break

            best_item = None
            best_value = float("-inf")
            best_leg_time = 0.0

            rejection_stats = {
                "time": 0,
                "budget": 0,
                "distance_score": 0,
                "eligible": 0,
            }

            rejection_samples = {
                "time": [],
                "budget": [],
                "distance_score": [],
            }

            for attraction in remaining:

                distance = calculate_distance(
                    current_lat,
                    current_lon,
                    attraction.latitude,
                    attraction.longitude
                )

                travel_time_minutes = (
                    distance / AVG_SPEED_KMH
                ) * 60

                total_leg_time = (
                    travel_time_minutes
                    + attraction.estimated_duration
                )

                if total_leg_time > remaining_time:
                    rejection_stats["time"] += 1

                    if len(rejection_samples["time"]) < 3:
                        rejection_samples["time"].append({
                            "name": attraction.name,
                            "distance_km": round(distance, 2),
                            "travel_min": round(travel_time_minutes, 2),
                            "visit_min": attraction.estimated_duration,
                            "total_leg_min": round(total_leg_time, 2),
                            "remaining_min": round(remaining_time, 2),
                        })

                    continue

                if (
                    trip_total_cost
                    + attraction.average_cost
                    > soft_budget_cap
                ):
                    rejection_stats["budget"] += 1

                    if len(rejection_samples["budget"]) < 3:
                        rejection_samples["budget"].append({
                            "name": attraction.name,
                            "trip_cost_so_far": round(trip_total_cost, 2),
                            "candidate_cost": attraction.average_cost,
                            "soft_budget_cap": round(soft_budget_cap, 2),
                        })

                    continue

                if (
                    distance > 25
                    and attraction.score
                    < high_score_threshold
                ):
                    rejection_stats["distance_score"] += 1

                    if len(rejection_samples["distance_score"]) < 3:
                        rejection_samples["distance_score"].append({
                            "name": attraction.name,
                            "distance_km": round(distance, 2),
                            "score": attraction.score,
                            "high_score_threshold": high_score_threshold,
                        })

                    continue

                rejection_stats["eligible"] += 1

                category_key = (
                    attraction.category
                    or (
                        attraction.categories[0]
                        if attraction.categories
                        else "uncategorized"
                    )
                )

                repeat_penalty = (
                    0.15
                    if used_categories[
                        category_key
                    ] >= 2
                    else 0.0
                )

                cluster_bonus = (
                    0.15
                    if id(attraction)
                    in cluster_ids
                    else 0.0
                )

                wiki_boost = 0.0

                if attraction.has_wiki_link:
                    wiki_boost = min(
                        attraction.popularity / 100,
                        0.15
                    )

                cost_ratio = min(
                    attraction.average_cost
                    / max(day_budget, 1),
                    2
                )

                nearby_bonus = (
                    0.08
                    if distance < 2
                    else 0.0
                )

                # --------------------------------------------
                # Replanning-specific signals
                # --------------------------------------------

                preferred_category_bonus = 0.0

                if (
                    is_target_day
                    and constraints.preferred_categories
                    and attraction_matches_categories(
                        attraction,
                        constraints.preferred_categories
                    )
                ):
                    preferred_category_bonus = 0.30

                travel_penalty_multiplier = 0.03

                if (
                    is_target_day
                    and constraints.minimize_travel
                ):
                    travel_penalty_multiplier = 0.12

                # --------------------------------------------
                # Final optimization value
                # --------------------------------------------

                value = (
                    attraction.score
                    - (
                        distance
                        * travel_penalty_multiplier
                    )
                    - (
                        cost_ratio * 0.10
                    )
                    + (
                        attraction.rating * 0.12
                    )
                    + cluster_bonus
                    + nearby_bonus
                    + wiki_boost
                    + preferred_category_bonus
                    - repeat_penalty
                )

                if value > best_value:
                    best_value = value
                    best_item = attraction
                    best_leg_time = total_leg_time

            print(f"\n[REPLAN DEBUG] Day {day_number}")
            print(
                f"Remaining time: {remaining_time:.2f} min"
            )
            print(
                f"Current position: {current_lat}, {current_lon}"
            )
            print(
                "Candidate rejection stats:",
                rejection_stats
            )

            if any(rejection_samples.values()):
                print(
                    "Rejection samples:",
                    rejection_samples
                )

            if best_item is not None:
                print(
                    "Selected:",
                    best_item.name,
                    "| value:",
                    round(best_value, 4),
                    "| leg time:",
                    round(best_leg_time, 2),
                    "min"
                )
            else:
                print("NO CANDIDATE SELECTED")
                break

            daily_route.append(
                attraction_to_dict(best_item)
            )

            time_spent_today += (
                best_leg_time
            )

            trip_total_cost += (
                best_item.average_cost
            )

            category_key = (
                best_item.category
                or (
                    best_item.categories[0]
                    if best_item.categories
                    else "uncategorized"
                )
            )

            used_categories[
                category_key
            ] += 1

            current_lat = (
                best_item.latitude
            )

            current_lon = (
                best_item.longitude
            )

            remaining.remove(
                best_item
            )

        itinerary.append({
            "dayNumber": day_number,
            "route": daily_route
        })

    # --------------------------------------------------------
    # STEP E — Response
    # --------------------------------------------------------

    return {
        "tripSummary": {
            "totalDays": payload.total_days,
            "attractionsCovered": sum(
                len(day["route"])
                for day in itinerary
            ),
            "totalEstimatedCost": round(
                trip_total_cost,
                2
            ),
            "tripType": trip_type,
            "replanned": constraints is not None,
            "targetDay": (
                constraints.target_day
                if constraints
                else None
            ),
            "effectiveBudget": round(
                effective_budget,
                2
            ),
            "effectiveDailyTimeLimit": (
                effective_daily_limit
            )
        },
        "days": itinerary
    }