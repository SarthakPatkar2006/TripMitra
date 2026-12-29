"""Road matrix integration and deterministic cross-day route improvement."""
import math
import logging
from statistics import median
import time
from collections import OrderedDict
from functools import lru_cache

import httpx

logging.getLogger("httpx").setLevel(logging.WARNING)
_matrix_cache = OrderedDict()


class UnreachableMatrixError(ValueError):
    """A provider explicitly reported a missing route."""


def parse_geoapify_block(data, rows, columns):
    """Read Geoapify's indexed or dense matrix, in km and minutes."""
    raw = data.get("sources_to_targets")
    if not isinstance(raw, list) or len(raw) != rows:
        raise ValueError("Invalid matrix rows")
    result = {}
    for i, row in enumerate(raw):
        if not isinstance(row, list):
            raise ValueError("Invalid matrix row")
        for position, cell in enumerate(row):
            if not isinstance(cell, dict):
                raise UnreachableMatrixError("Unreachable matrix cell")
            source = cell.get("source_index", i)
            target = cell.get("target_index", position)
            if not isinstance(source, int) or not isinstance(target, int) or not (0 <= source < rows and 0 <= target < columns):
                raise ValueError("Invalid matrix index")
            distance, duration = cell.get("distance"), cell.get("time")
            if not isinstance(distance, (int, float)) or not isinstance(duration, (int, float)):
                raise UnreachableMatrixError("Unreachable matrix cell")
            if not math.isfinite(distance) or not math.isfinite(duration) or distance < 0 or duration < 0:
                raise ValueError("Invalid matrix value")
            if (source, target) in result:
                raise ValueError("Duplicate matrix cell")
            result[source, target] = (distance / 1000, duration / 60)
    if len(result) != rows * columns:
        raise ValueError("Incomplete matrix")
    return result


async def geoapify_matrix(points, api_key, mode="drive", max_cells=2500):
    """Fetch a complete matrix. Never substitute straight lines for missing road legs."""
    n = len(points)
    if not api_key:
        return None, "not_configured"
    if n * n > max_cells:
        return None, "matrix_size_limit"
    key = (tuple(points), mode, max_cells)
    cached = _matrix_cache.get(key)
    if cached and time.monotonic() - cached[0] < 300:
        _matrix_cache.move_to_end(key)
        return cached[1], "cache"
    distances = [[0.0] * n for _ in range(n)]
    times = [[0.0] * n for _ in range(n)]
    try:
        async with httpx.AsyncClient(timeout=8.0) as client:
            # Each request stays below the provider's 1,000-cell limit.
            for a in range(0, n, 25):
                for b in range(0, n, 40):
                    sources, targets = points[a:a + 25], points[b:b + 40]
                    body = {
                        "mode": mode, "units": "metric",
                        "sources": [{"location": [lon, lat]} for lat, lon in sources],
                        "targets": [{"location": [lon, lat]} for lat, lon in targets],
                    }
                    response = await client.post(
                        "https://api.geoapify.com/v1/routematrix",
                        params={"apiKey": api_key}, json=body,
                    )
                    response.raise_for_status()
                    block = parse_geoapify_block(response.json(), len(sources), len(targets))
                    for (i, j), (distance, duration) in block.items():
                        distances[a + i][b + j] = distance
                        times[a + i][b + j] = duration
    except UnreachableMatrixError:
        return None, "unreachable"
    except (httpx.HTTPError, ValueError, TypeError, KeyError):
        # Avoid logging request URLs, which contain the API key.
        return None, "provider_error_or_unreachable"
    result = (distances, times)
    _matrix_cache[key] = (time.monotonic(), result)
    _matrix_cache.move_to_end(key)
    while len(_matrix_cache) > 16:
        _matrix_cache.popitem(last=False)
    return result, "live"


async def geoapify_route_plan(attractions, api_key, days, mode, start_coordinate,
                              day_window_minutes, end_coordinate=None,
                              day_start_minute=540, timeout_seconds=8.0):
    """Ask Geoapify to assign and order attraction jobs across trip days.

    Returns (day_routes, status). Any provider or response failure is explicit
    so the caller can safely use its local planner without losing selected POIs.
    Coordinates use Geoapify's [longitude, latitude] order.
    """
    if not api_key:
        return None, "not_configured"
    if not attractions or days < 1:
        return None, "invalid_request"
    if len(attractions) + 1 > 300:
        return None, "coordinate_limit"
    mode = mode if mode in ("drive", "walk", "bicycle") else "drive"
    lon, lat = start_coordinate
    agents = []
    for day in range(days):
        agent = {
            "id": f"day-{day + 1}",
            "start_location": [lon, lat],
            "time_windows": [[0, max(1, int(day_window_minutes * 60))]],
        }
        if end_coordinate is not None:
            agent["end_location"] = [end_coordinate[0], end_coordinate[1]]
        agents.append(agent)
    def minute_of_day(value):
        try:
            hour, minute = map(int, value.split(":"))
            return hour * 60 + minute if 0 <= hour <= 23 and 0 <= minute <= 59 else None
        except (AttributeError, TypeError, ValueError):
            return None

    jobs = []
    for index, place in enumerate(attractions):
        job = {
            "id": f"place-{index}",
            "location": [place.longitude, place.latitude],
            "duration": max(1, int(place.estimated_duration * 60)),
            "priority": 100,
            "description": place.name[:120],
        }
        # Geoapify has one shared request for all days, so a weekday-specific
        # opening calendar cannot be represented without falsely constraining
        # jobs. Send only hours that are static for the whole trip; the engine
        # validates weekday calendars after assignment.
        if not place.opening_hours_by_weekday:
            opening = minute_of_day(place.opening_time)
            closing = minute_of_day(place.closing_time)
            duration = max(1, int(place.estimated_duration))
            earliest = max(0, (opening if opening is not None else day_start_minute) - day_start_minute)
            latest = min(day_window_minutes, (closing - duration - day_start_minute)
                         if closing is not None else day_window_minutes - duration)
            if (opening is not None or closing is not None) and latest >= earliest:
                job["time_windows"] = [[earliest * 60, latest * 60]]
        jobs.append(job)

    body = {
        "mode": mode,
        "type": "short",
        "agents": agents,
        "jobs": jobs,
    }
    try:
        async with httpx.AsyncClient(timeout=timeout_seconds) as client:
            response = await client.post(
                "https://api.geoapify.com/v1/routeplanner",
                params={"apiKey": api_key}, json=body,
            )
            response.raise_for_status()
            data = response.json()
        if not isinstance(data, dict) or not isinstance(data.get("features"), list):
            return None, "invalid_response"
        properties = data.get("properties") or {}
        issues = properties.get("issues") or {}
        unassigned = issues.get("unassignedJobs", issues.get("unassigned_jobs", []))
        if unassigned:
            return None, "unassigned_jobs"

        routes = [[] for _ in range(days)]
        seen = set()
        for feature in data["features"]:
            plan = feature.get("properties") or {}
            day = plan.get("agent_index")
            if not isinstance(day, int) or not 0 <= day < days:
                return None, "invalid_response"
            actions = plan.get("actions") or []
            ordered = []
            for action in actions:
                job_index = action.get("job_index")
                if isinstance(job_index, int) and 0 <= job_index < len(attractions):
                    ordered.append(job_index)
            if not ordered:
                for waypoint in plan.get("waypoints") or []:
                    for action in waypoint.get("actions") or []:
                        job_index = action.get("job_index")
                        if isinstance(job_index, int) and 0 <= job_index < len(attractions):
                            ordered.append(job_index)
            for index in ordered:
                if index in seen:
                    return None, "duplicate_job"
                seen.add(index)
                routes[day].append(index)

        if len(seen) != len(attractions):
            return None, "unassigned_jobs"
        return routes, "live"
    except (httpx.HTTPError, ValueError, TypeError, KeyError):
        # HTTP request URLs contain the API key; never include them in diagnostics.
        return None, "provider_error"


def route_totals(order, distances, times, visit_minutes):
    """Return drive distance and total route time for an open route from node 0."""
    distance = 0.0
    minutes = 0.0
    previous = 0
    for stop in order:
        node = stop + 1
        distance += distances[previous][node]
        minutes += times[previous][node] + visit_minutes[stop]
        previous = node
    return distance, minutes


def _pareto_insert(bucket, candidate):
    """Keep nondominated (minutes, km, order) labels for an exact route state."""
    minutes, distance, order = candidate
    if any(old_minutes <= minutes and old_distance <= distance
           for old_minutes, old_distance, _ in bucket):
        return
    bucket[:] = [(old_minutes, old_distance, old_order)
                 for old_minutes, old_distance, old_order in bucket
                 if not (minutes <= old_minutes and distance <= old_distance)]
    bucket.append(candidate)


def optimize_route_order(distances, times, stops, time_budget_minutes):
    """Optimize an open, directed route from matrix node 0.

    Small sets use a Pareto-label Held-Karp dynamic program, maximizing the
    number of optional stops under the time budget and then minimizing road
    distance. Larger sets use a deterministic nearest-neighbor seed and 2-opt.
    All mandatory stops must fit; otherwise return an explicit infeasible result.
    """
    count = len(stops)
    if count == 0:
        raise ValueError("Select at least one stop.")
    budget = int(time_budget_minutes)
    required = {i for i, stop in enumerate(stops) if stop.get("mustVisit", True)}
    visit = [max(0, int(stop.get("estimatedDuration", 0) or 0)) for stop in stops]

    def totals(order):
        return route_totals(order, distances, times, visit)

    if count <= 12:
        # state[(mask,last)] holds nondominated elapsed-time / distance labels.
        states = {}
        for last in range(count):
            leg_minutes = int(math.ceil(times[0][last + 1])) + visit[last]
            if leg_minutes <= budget:
                states[(1 << last, last)] = [(leg_minutes, distances[0][last + 1], (last,))]
        for size in range(1, count):
            layer = [(key, labels) for key, labels in list(states.items()) if key[0].bit_count() == size]
            for (mask, last), labels in layer:
                for minutes, distance, order in labels:
                    for nxt in range(count):
                        if mask & (1 << nxt):
                            continue
                        next_minutes = minutes + int(math.ceil(times[last + 1][nxt + 1])) + visit[nxt]
                        if next_minutes > budget:
                            continue
                        key = (mask | (1 << nxt), nxt)
                        bucket = states.setdefault(key, [])
                        _pareto_insert(bucket, (next_minutes, distance + distances[last + 1][nxt + 1], order + (nxt,)))

        candidates = []
        for (mask, _), labels in states.items():
            if not all(mask & (1 << i) for i in required):
                continue
            for minutes, distance, order in labels:
                candidates.append((mask.bit_count(), distance, minutes, order))
        if not candidates:
            minimum = _exact_minimum_route_minutes(distances, times, visit, required or set(range(count)))
            return {"feasible": False, "requiredMinutes": minimum, "order": [], "distanceKm": 0, "totalMinutes": 0,
                    "algorithm": "held_karp_pareto_exact", "exact": True}
        best = min(candidates, key=lambda item: (-item[0], item[1], item[2], item[3]))
        order = list(best[3])
        return {"feasible": True, "order": order, "distanceKm": round(best[1], 2),
                "totalMinutes": best[2], "visitedCount": best[0],
                "algorithm": "held_karp_pareto_exact", "exact": True}

    required_order = _nearest_neighbor_order(distances, times, visit, required)
    required_order = _two_opt_order(required_order, distances, times, visit, objective="time")
    required_distance, required_minutes = totals(required_order)
    if required_minutes > budget:
        return {"feasible": False, "requiredMinutes": required_minutes, "order": [], "distanceKm": 0, "totalMinutes": 0,
                "algorithm": "nearest_neighbor_2opt", "exact": False}

    order = required_order[:]
    remaining = set(range(count)) - set(order)
    while remaining:
        choices = []
        for stop in remaining:
            for position in range(len(order) + 1):
                candidate = order[:position] + [stop] + order[position:]
                distance, minutes = totals(candidate)
                if minutes <= budget:
                    choices.append((distance, minutes, stop, position, candidate))
        if not choices:
            break
        _, _, stop, _, order = min(choices, key=lambda item: (item[0], item[1], item[2], item[3]))
        remaining.remove(stop)
    # Distance improvements must preserve the time-budget feasibility found
    # during insertion. Directed road costs make a reversed segment's duration
    # different, so ordinary 2-opt can otherwise push the route over budget.
    order = _two_opt_order(order, distances, times, visit, objective="distance", max_minutes=budget)
    distance, minutes = totals(order)
    return {"feasible": True, "order": order, "distanceKm": round(distance, 2),
            "totalMinutes": int(math.ceil(minutes)), "visitedCount": len(order),
            "algorithm": "nearest_neighbor_2opt", "exact": False}


def _minimum_required_route_minutes(distances, times, visit, required):
    if not required:
        return 0
    order = _nearest_neighbor_order(distances, times, visit, required)
    order = _two_opt_order(order, distances, times, visit, objective="time")
    return int(math.ceil(route_totals(order, distances, times, visit)[1]))


def _exact_minimum_route_minutes(distances, times, visit, required):
    nodes = sorted(required)
    if not nodes:
        return 0
    states = {}
    for last in nodes:
        states[(1 << last, last)] = int(math.ceil(times[0][last + 1])) + visit[last]
    for size in range(1, len(nodes)):
        layer = [(key, value) for key, value in list(states.items()) if key[0].bit_count() == size]
        for (mask, last), minutes in layer:
            for nxt in nodes:
                if mask & (1 << nxt):
                    continue
                key = (mask | (1 << nxt), nxt)
                candidate = minutes + int(math.ceil(times[last + 1][nxt + 1])) + visit[nxt]
                states[key] = min(states.get(key, math.inf), candidate)
    full = sum(1 << node for node in nodes)
    return min((value for (mask, _), value in states.items() if mask == full), default=0)


def _nearest_neighbor_order(distances, times, visit, nodes):
    remaining = set(nodes)
    order = []
    current = 0
    while remaining:
        nxt = min(remaining, key=lambda i: (times[current][i + 1] + visit[i], distances[current][i + 1], i))
        order.append(nxt)
        remaining.remove(nxt)
        current = nxt + 1
    return order


def _two_opt_order(order, distances, times, visit, objective="distance", max_minutes=None):
    best = list(order)
    def cost(candidate):
        distance, minutes = route_totals(candidate, distances, times, visit)
        return (minutes, distance) if objective == "time" else (distance, minutes)
    improved = True
    while improved:
        improved = False
        best_cost = cost(best)
        for left in range(len(best) - 1):
            for right in range(left + 1, len(best)):
                candidate = best[:left] + list(reversed(best[left:right + 1])) + best[right + 1:]
                if max_minutes is not None and route_totals(candidate, distances, times, visit)[1] > max_minutes:
                    continue
                candidate_cost = cost(candidate)
                if candidate_cost < best_cost:
                    best, improved = candidate, True
                    break
            if improved:
                break
    return best


async def geoapify_route_geometry(points, api_key, mode="drive", timeout_seconds=10.0):
    """Get road-following GeoJSON for the already optimized ordered waypoints."""
    if not api_key or len(points) < 2:
        return None
    waypoints = "|".join(f"{float(lat)},{float(lon)}" for lat, lon in points)
    try:
        async with httpx.AsyncClient(timeout=timeout_seconds) as client:
            response = await client.get("https://api.geoapify.com/v1/routing", params={
                "waypoints": waypoints, "mode": mode, "format": "geojson", "apiKey": api_key,
            })
            response.raise_for_status()
            data = response.json()
        features = data.get("features") if isinstance(data, dict) else None
        if not features or not isinstance(features[0].get("geometry"), dict):
            return None
        geometry = features[0]["geometry"]
        if geometry.get("type") not in ("LineString", "MultiLineString"):
            return None
        return geometry
    except (httpx.HTTPError, ValueError, TypeError, KeyError):
        return None


def route_diameter(route, matrix):
    """Maximum symmetric pair distance within a day, excluding hotel legs."""
    if matrix is None or len(route) < 2:
        return 0.0
    return max((matrix[a + 1][b + 1] + matrix[b + 1][a + 1]) / 2
               for pos, a in enumerate(route) for b in route[pos + 1:])


def route_quality(route, matrix, names):
    """Local spread and a symmetric minimum-tree detour proxy, excluding hotel legs."""
    def distance(a, b):
        return (matrix[a + 1][b + 1] + matrix[b + 1][a + 1]) / 2
    legs = [(a, b, distance(a, b)) for a, b in zip(route, route[1:])]
    typical = median([leg[2] for leg in legs]) if len(legs) >= 3 else None
    long_legs = [{"from": names[a], "to": names[b], "km": round(km, 2)}
                 for a, b, km in legs if typical is not None and km >= 5 and km > 2.5 * typical]
    tree = 0.0
    if len(route) > 1:
        visited, remaining = {route[0]}, set(route[1:])
        while remaining:
            km, node = min((distance(a, b), b) for a in visited for b in remaining)
            tree += km
            visited.add(node)
            remaining.remove(node)
    return {
        "diameterKm": round(route_diameter(route, matrix), 2),
        "maxLocalLegKm": round(max((leg[2] for leg in legs), default=0), 2),
        "detourAboveTreeKm": round(max(0, sum(leg[2] for leg in legs) - tree), 2),
        "longLegs": long_legs,
    }


def improve_across_days(routes, evaluate, distance_matrix=None, max_passes=8, max_evaluations=20000):
    """Improve feasible visits, travel and geographic cohesion across days."""
    routes = [list(route) for route in routes]
    n = sum(map(len, routes))
    if n > 40:
        return routes, {"evaluations": 0, "limited": True}
    cached = lru_cache(maxsize=20000)(lambda day, route: evaluate(day, list(route)))

    def pair_distance(a, b):
        if distance_matrix is None:
            return 0.0
        return (distance_matrix[a + 1][b + 1] + distance_matrix[b + 1][a + 1]) / 2

    def score(candidate):
        stats = [cached(day, tuple(route)) for day, route in enumerate(candidate)]
        # Schedule as many selected places as possible, use every feasible
        # requested day, then minimize total road distance only. Day coverage
        # is a hard itinerary requirement, not a workload-balance preference.
        scheduled_days = sum(s[0] > 0 for s in stats)
        required_days = min(n, len(routes))
        missing_days = max(0, required_days - scheduled_days)
        return (-sum(s[0] for s in stats), missing_days, round(sum(s[2] for s in stats), 7))

    seeds = [routes]
    # Build an independent distance-based starting point with farthest-first
    # medoids. This escapes local optima caused by the initial day partition.
    if distance_matrix is not None and routes:
        places = sorted({i for route in routes for i in route})
        k = min(len(routes), len(places))
        if k:
            first = min(places, key=lambda i: distance_matrix[0][i + 1])
            medoids = [first]
            while len(medoids) < k:
                remaining = [i for i in places if i not in medoids]
                medoids.append(max(remaining, key=lambda i: min(pair_distance(i, m) for m in medoids)))
            clustered = [[] for _ in routes]
            for i in medoids:
                clustered[medoids.index(i)].append(i)
            for i in places:
                if i in medoids:
                    continue
                target = min(range(k), key=lambda j: pair_distance(i, medoids[j]))
                clustered[target].append(i)
            # Keep day identities stable by assigning medoid groups to the
            # nearest existing day's hotel anchor, then let optimization refine.
            seeds.append(clustered)

    evaluations = 0
    global_best, global_score = routes, score(routes)
    for initial in seeds:
        current = [list(route) for route in initial]
        current_score = score(current)
        for _ in range(max_passes):
            best, next_score = None, current_score

            def consider(changes):
                nonlocal evaluations, best, next_score
                if evaluations >= max_evaluations:
                    return
                candidate = current[:]
                for day, route in changes.items():
                    candidate[day] = route
                value = score(candidate)
                evaluations += 1
                if value < next_score:
                    best, next_score = candidate, value

            for a, route in enumerate(current):
                for i in range(len(route)):
                    for j in range(i + 2, len(route) + 1):
                        consider({a: route[:i] + route[i:j][::-1] + route[j:]})
                for b in range(a + 1, len(current)):
                    other = current[b]
                    consider({a: other[:], b: route[:]})
                    for i in range(len(route)):
                        for j in range(len(other)):
                            left, right = route[:], other[:]
                            left[i], right[j] = right[j], left[i]
                            consider({a: left, b: right})
                    for source_day, target_day in ((a, b), (b, a)):
                        source, target = current[source_day], current[target_day]
                        for size in (1, 2, 3):
                            if size > len(source) or (size == len(source) and n >= len(current)):
                                continue
                            for i in range(len(source) - size + 1):
                                block = source[i:i + size]
                                rest = source[:i] + source[i + size:]
                                for pos in range(len(target) + 1):
                                    consider({source_day: rest, target_day: target[:pos] + block + target[pos:]})
                    if evaluations >= max_evaluations:
                        break
                if evaluations >= max_evaluations:
                    break
            if best is None:
                break
            current, current_score = best, next_score
            if evaluations >= max_evaluations:
                break
        if current_score < global_score:
            global_best, global_score = current, current_score
        if evaluations >= max_evaluations:
            break
    return global_best, {
        "evaluations": evaluations,
        "limited": evaluations >= max_evaluations,
        "scheduledDays": sum(bool(route) for route in global_best),
        "requiredDays": min(n, len(routes)),
    }

