from fastapi import FastAPI
from pydantic import BaseModel
from typing import List, Optional
from collections import defaultdict
import math

app = FastAPI()

AVG_SPEED_KMH = 25.0

# --- 1. DATA MODELS ---
class UserPreferences(BaseModel):
    max_budget: float
    interests: List[str]

class Attraction(BaseModel):
    name: str
    category: Optional[str] = None
    categories: List[str] = []
    average_cost: float
    estimated_duration: int
    rating: float
    has_wiki_link: bool = False
    popularity: float = 0.0     # Node-computed popularity signal
    score: float = 0.0          # Node-computed final ranking score - trusted as-is
    formatted: Optional[str] = None
    latitude: float
    longitude: float

class EngineRequest(BaseModel):
    preferences: UserPreferences
    attractions: List[Attraction]
    start_latitude: float
    start_longitude: float
    total_days: int
    daily_time_limit: int

# --- 2. HELPERS ---
def calculate_distance(lat1, lon1, lat2, lon2):
    R = 6371.0
    lat1_rad = math.radians(lat1)
    lon1_rad = math.radians(lon1)
    lat2_rad = math.radians(lat2)
    lon2_rad = math.radians(lon2)
    dlon = lon2_rad - lon1_rad
    dlat = lat2_rad - lat1_rad
    a = math.sin(dlat / 2) ** 2 + math.cos(lat1_rad) * math.cos(lat2_rad) * math.sin(dlon / 2) ** 2
    c = 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))
    return R * c

def attraction_to_dict(attr: Attraction):
    # Point 6: pass through Node's field names untouched - no cost/duration renaming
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
        "has_wiki_link": attr.has_wiki_link
    }

def kmeans_clusters(attractions: List[Attraction], k: int, iterations: int = 15):
    """
    Lightweight k-means over lat/lon so each day's stops are drawn from a
    geographically coherent group (Priority 3, point 13). Deterministic
    seeding (no randomness) so identical requests produce identical plans.
    """
    if k <= 0 or not attractions:
        return []

    if len(attractions) <= k:
        clusters = [[a] for a in attractions]
        clusters += [[] for _ in range(k - len(attractions))]
        return clusters

    sorted_by_pos = sorted(attractions, key=lambda a: (a.latitude, a.longitude))
    step = len(sorted_by_pos) / k
    centroids = [(sorted_by_pos[int(i * step)].latitude, sorted_by_pos[int(i * step)].longitude) for i in range(k)]

    assignment = [0] * len(attractions)
    for _ in range(iterations):
        for i, a in enumerate(attractions):
            best_c, best_d = 0, float("inf")
            for ci, (clat, clon) in enumerate(centroids):
                d = calculate_distance(a.latitude, a.longitude, clat, clon)
                if d < best_d:
                    best_d = d
                    best_c = ci
            assignment[i] = best_c

        sums = [[0.0, 0.0, 0] for _ in range(k)]
        for i, a in enumerate(attractions):
            c = assignment[i]
            sums[c][0] += a.latitude
            sums[c][1] += a.longitude
            sums[c][2] += 1

        centroids = [
            (sums[ci][0] / sums[ci][2], sums[ci][1] / sums[ci][2]) if sums[ci][2] > 0 else centroids[ci]
            for ci in range(k)
        ]

    clusters = [[] for _ in range(k)]
    for i, a in enumerate(attractions):
        clusters[assignment[i]].append(a)
    return clusters

# --- 3. ENDPOINTS ---
@app.get("/")
async def root():
    return {"message": "TripMitra Optimization Engine is running!"}

@app.post("/generate-plan")
async def generate_plan(payload: EngineRequest):
    # Priority 1: no re-ranking here. Node already scored every attraction
    # (category fit, popularity, rating, cost all baked into `score`), so
    # this engine trusts that number instead of recomputing its own.
    feasible = [a for a in payload.attractions if a.estimated_duration <= payload.daily_time_limit]

    trip_type = payload.preferences.interests[0] if payload.preferences.interests else None

    if not feasible:
        return {
            "tripSummary": {
                "totalDays": payload.total_days,
                "attractionsCovered": 0,
                "totalEstimatedCost": 0,
                "tripType": trip_type
            },
            "days": [{"dayNumber": d, "route": []} for d in range(1, payload.total_days + 1)]
        }

    # Point 10, score-scale-agnostic version: rather than a hardcoded absolute
    # score cutoff (which assumes we know Node's score range), this takes the
    # top 20% of THIS batch by score as "famous enough to justify the detour."
    scores_sorted = sorted((a.score for a in feasible), reverse=True)
    cutoff_idx = max(0, int(len(scores_sorted) * 0.2) - 1)
    high_score_threshold = scores_sorted[cutoff_idx]

    day_budget = payload.preferences.max_budget / max(payload.total_days, 1)
    avg_duration = max(
        15,
        sum(a.estimated_duration for a in feasible) / len(feasible)
    )

    day_clusters = kmeans_clusters(feasible, payload.total_days)
    for cluster in day_clusters:
        cluster.sort(
            key=lambda x: x.score,
            reverse=True
        )

    remaining = list(feasible)
    itinerary = []
    trip_total_cost = 0.0
    soft_budget_cap = payload.preferences.max_budget * 1.05  # Point 16

    for day_index in range(payload.total_days):
        daily_route = []
        time_spent_today = 0
        current_lat = payload.start_latitude
        current_lon = payload.start_longitude
        used_categories = defaultdict(int)

        cluster_ids = {id(a) for a in day_clusters[day_index]} if day_index < len(day_clusters) else set()

        # Point 11: stop count follows how much time is actually available
        # today instead of a fixed constant, bounded so it can't degenerate
        # into either 20 tiny memorials or 1 forced museum visit.
        max_stops_today = max(3, min(8, int(payload.daily_time_limit // avg_duration)))

        while remaining and len(daily_route) < max_stops_today:
            remaining_time = payload.daily_time_limit - time_spent_today
            if remaining_time <= 0:
                break

            best_item = None
            best_value = float("-inf")
            best_leg_time = 0

            for attr in remaining:
                dist = calculate_distance(current_lat, current_lon, attr.latitude, attr.longitude)
                travel_time_mins = (dist / AVG_SPEED_KMH) * 60
                total_leg_time = travel_time_mins + attr.estimated_duration

                if total_leg_time > remaining_time:
                    continue
                if trip_total_cost + attr.average_cost > soft_budget_cap:
                    continue
                if dist > 25 and attr.score < high_score_threshold:
                    continue

                category_key = attr.category or (attr.categories[0] if attr.categories else "uncategorized")
                repeat_penalty = 0.15 if used_categories[category_key] >= 2 else 0.0  # Point 8
                cluster_bonus = 0.15 if id(attr) in cluster_ids else 0.0

                wiki_boost = 0.0
                if attr.has_wiki_link:
                    wiki_boost = min(attr.popularity / 100, 0.15)

                cost_ratio = min(
                    attr.average_cost / max(day_budget, 1),
                    2
                )
                nearby_bonus = 0.08 if dist < 2 else 0.0

                # Point 12
                value = (
                    attr.score
                    - (dist * 0.03)
                    - (cost_ratio * 0.10)
                    + (attr.rating * 0.12)
                    + cluster_bonus
                    + nearby_bonus
                    + wiki_boost
                    - repeat_penalty
                )

                if value > best_value:
                    best_value = value
                    best_item = attr
                    best_leg_time = total_leg_time

            if best_item is None:
                break

            daily_route.append(attraction_to_dict(best_item))
            time_spent_today += best_leg_time
            trip_total_cost += best_item.average_cost

            category_key = best_item.category or (best_item.categories[0] if best_item.categories else "uncategorized")
            used_categories[category_key] += 1

            current_lat = best_item.latitude
            current_lon = best_item.longitude

            remaining.remove(best_item)

        itinerary.append({"dayNumber": day_index + 1, "route": daily_route})

    return {
        "tripSummary": {
            "totalDays": payload.total_days,
            "attractionsCovered": sum(len(day["route"]) for day in itinerary),
            "totalEstimatedCost": trip_total_cost,
            "tripType": trip_type
        },
        "days": itinerary
    }