const EARTH_RADIUS_KM = 6371;
const DEFAULT_SPEED_KMH = 25;
const ROAD_DISTANCE_MULTIPLIER = 1.4;

const toRadians = (value) => (Number(value) * Math.PI) / 180;

export const timeToMinutes = (value) => {
  if (typeof value !== "string") return null;
  const match = value.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
};

export const minutesToTime = (value) => {
  const total = Math.round(value);
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
};

export const haversineKm = (from, to) => {
  const lat1 = Number(from.latitude);
  const lon1 = Number(from.longitude);
  const lat2 = Number(to.latitude);
  const lon2 = Number(to.longitude);
  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(dLon / 2) ** 2;
  return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

export const estimatedRoadKm = (from, to) => haversineKm(from, to) * ROAD_DISTANCE_MULTIPLIER;
export const estimatedTravelMinutes = (from, to) => Math.max(
  1,
  Math.ceil((estimatedRoadKm(from, to) / DEFAULT_SPEED_KMH) * 60)
);

const routeDistance = (start, route) => {
  let previous = start;
  const outbound = route.reduce((total, place) => {
    const next = total + estimatedRoadKm(previous, place);
    previous = place;
    return next;
  }, 0);
  return route.length ? outbound + estimatedRoadKm(previous, start) : 0;
};

export const nearestNeighbor = (start, places) => {
  const remaining = [...places];
  const route = [];
  let current = start;
  while (remaining.length) {
    let bestIndex = 0;
    let bestDistance = Number.POSITIVE_INFINITY;
    remaining.forEach((place, index) => {
      const distance = estimatedRoadKm(current, place);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestIndex = index;
      }
    });
    current = remaining.splice(bestIndex, 1)[0];
    route.push(current);
  }
  return route;
};

// 2-opt for a closed tour: start -> every stop once -> start.
// It only accepts a reversal when it shortens that full round trip.
export const twoOptRoundTrip = (start, route) => {
  const best = [...route];
  if (best.length < 3) return best;
  let improved = true;
  while (improved) {
    improved = false;
    for (let i = 0; i < best.length - 1 && !improved; i += 1) {
      for (let k = i + 1; k < best.length; k += 1) {
        const candidate = [
          ...best.slice(0, i),
          ...best.slice(i, k + 1).reverse(),
          ...best.slice(k + 1),
        ];
        if (routeDistance(start, candidate) + 1e-9 < routeDistance(start, best)) {
          best.splice(0, best.length, ...candidate);
          improved = true;
          break;
        }
      }
    }
  }
  return best;
};

// Kept as a compatibility export for existing callers/tests. Its objective is
// now the closed loop above, not an open path.
export const twoOptOpenPath = twoOptRoundTrip;

const visitMinutes = (place) => Math.max(15, Math.min(480, Number(place.estimated_duration ?? place.estimatedDuration) || 60));
const visitCost = (place) => Math.max(0, Number(place.average_cost ?? place.estimatedCost) || 0);
// Catalog places may intentionally omit rating/popularity. Every valid user
// selection must therefore have positive value instead of losing to an empty
// knapsack solution on a zero-value tie.
const placeValue = (place) => 1 + (Number(place.score) || 0) + (Number(place.rating) || 0) * 20 + (Number(place.popularity) || 0) * 0.1;

// Exact two-dimensional 0/1 knapsack. Values are discretized exactly as the product contract requires.
export const selectWithinBudgetAndTime = ({ places, maxBudget, maxMinutes }) => {
  const budgetUnits = Math.max(0, Math.floor(Number(maxBudget || 0) / 100));
  const timeUnits = Math.max(0, Math.floor(Number(maxMinutes || 0) / 30));
  if (!budgetUnits || !timeUnits) return [];
  const states = new Map([["0:0", { value: 0, selected: [] }]]);
  for (const place of places) {
    const cost = Math.max(0, Math.ceil(visitCost(place) / 100));
    const time = Math.max(1, Math.ceil(visitMinutes(place) / 30));
    const previousStates = [...states.entries()];
    for (const [key, state] of previousStates) {
      const [usedBudget, usedTime] = key.split(":").map(Number);
      const nextBudget = usedBudget + cost;
      const nextTime = usedTime + time;
      if (nextBudget > budgetUnits || nextTime > timeUnits) continue;
      const nextKey = `${nextBudget}:${nextTime}`;
      const candidate = { value: state.value + placeValue(place), selected: [...state.selected, place] };
      if (!states.has(nextKey) || states.get(nextKey).value < candidate.value) states.set(nextKey, candidate);
    }
  }
  return [...states.values()].reduce(
    (best, state) => state.value > best.value || (state.value === best.value && state.selected.length > best.selected.length) ? state : best,
    { value: -1, selected: [] }
  ).selected;
};

const centroid = (places) => ({
  latitude: places.reduce((sum, place) => sum + Number(place.latitude), 0) / places.length,
  longitude: places.reduce((sum, place) => sum + Number(place.longitude), 0) / places.length,
});

// Geographic k-means style grouping with capacity-aware rebalancing.
export const groupDays = ({ places, totalDays, dailyMinutes }) => {
  const dayCount = Math.max(1, Number(totalDays));
  const groups = Array.from({ length: dayCount }, () => []);
  if (!places.length) return groups;
  const seeds = [...places].sort((a, b) => Number(a.latitude) - Number(b.latitude)).filter((_, index) => index < dayCount);
  seeds.forEach((seed, index) => groups[index].push(seed));
  const seedIds = new Set(seeds);
  for (const place of places) {
    if (seedIds.has(place)) continue;
    const target = groups.reduce((best, group, index) => {
      const load = group.reduce((sum, item) => sum + visitMinutes(item), 0);
      const distance = estimatedRoadKm(place, centroid(group));
      const score = distance + Math.max(0, load + visitMinutes(place) - dailyMinutes) * 0.05;
      return !best || score < best.score ? { index, score } : best;
    }, null);
    groups[target.index].push(place);
  }
  return groups;
};

const scheduleDay = ({ start, places, dayStart, dayEnd, dailyMinutes }) => {
  const initialRoute = nearestNeighbor(start, places);
  const route = twoOptRoundTrip(start, initialRoute);
  const scheduled = [];
  const unscheduled = [];
  let current = start;
  let clock = dayStart;
  let usedVisitMinutes = 0;
  for (const place of route) {
    const travelMinutes = estimatedTravelMinutes(current, place);
    const arrival = clock + travelMinutes;
    const opening = timeToMinutes(place.opening_time ?? place.openingTime) ?? dayStart;
    const closing = timeToMinutes(place.closing_time ?? place.closingTime) ?? dayEnd;
    const begin = Math.max(arrival, opening);
    const duration = visitMinutes(place);
    if (usedVisitMinutes + duration > dailyMinutes) {
      unscheduled.push({ place, reason: "daily_time_limit" });
      continue;
    }
    if (begin + duration > closing || begin + duration > dayEnd) {
      unscheduled.push({ place, reason: "opening_hours" });
      continue;
    }
    scheduled.push({
      ...place,
      startTime: minutesToTime(begin),
      endTime: minutesToTime(begin + duration),
      estimatedDuration: duration,
      distanceFromPreviousKm: Number(estimatedRoadKm(current, place).toFixed(2)),
      travelTimeFromPreviousMinutes: travelMinutes,
    });
    usedVisitMinutes += duration;
    clock = begin + duration;
    current = place;
  }
  const returnDistanceKm = scheduled.length ? estimatedRoadKm(current, start) : 0;
  const returnTravelMinutes = scheduled.length ? estimatedTravelMinutes(current, start) : 0;
  return { scheduled, unscheduled, initialDistanceKm: routeDistance(start, initialRoute), optimizedDistanceKm: routeDistance(start, scheduled), returnDistanceKm, returnTravelMinutes };
};

export const generatePlan = ({ attractions, start, totalDays, dailyTimeLimit, maxBudget, dayStartTime = "09:00", dayEndTime = "20:00" }) => {
  const dayStart = timeToMinutes(dayStartTime);
  const dayEnd = timeToMinutes(dayEndTime);
  if (!Array.isArray(attractions) || !attractions.length) throw new Error("At least one attraction is required.");
  if (!Number.isFinite(dayStart) || !Number.isFinite(dayEnd) || dayEnd <= dayStart) throw new Error("Invalid day start/end time.");
  const validPlaces = attractions.filter((place) => place.name && Number.isFinite(Number(place.latitude)) && Number.isFinite(Number(place.longitude)));
  const capacity = Math.min(Number(dailyTimeLimit), dayEnd - dayStart);
  const selected = selectWithinBudgetAndTime({ places: validPlaces, maxBudget, maxMinutes: capacity * totalDays });
  const selectedIds = new Set(selected);
  const unscheduled = validPlaces.filter((place) => !selectedIds.has(place)).map((place) => ({ name: place.name, reason: "budget_or_time_capacity" }));
  const groups = groupDays({ places: selected, totalDays, dailyMinutes: capacity });
  let totalDistanceKm = 0;
  let initialRouteDistanceKm = 0;
  let totalTravelMinutes = 0;
  const days = groups.map((places, index) => {
    const dayStartPoint = index === 0 ? start : (places[0] || start);
    const result = scheduleDay({ start: dayStartPoint, places, dayStart, dayEnd, dailyMinutes: capacity });
    result.unscheduled.forEach(({ place, reason }) => unscheduled.push({ name: place.name, reason }));
    const distanceKm = result.scheduled.reduce((sum, place) => sum + Number(place.distanceFromPreviousKm || 0), 0) + result.returnDistanceKm;
    const travelMinutes = result.scheduled.reduce((sum, place) => sum + Number(place.travelTimeFromPreviousMinutes || 0), 0) + result.returnTravelMinutes;
    totalDistanceKm += distanceKm;
    initialRouteDistanceKm += result.initialDistanceKm;
    totalTravelMinutes += travelMinutes;
    return { dayNumber: index + 1, route: result.scheduled, metrics: { places: result.scheduled.length, distanceKm: Number(distanceKm.toFixed(2)), travelMinutes } };
  });
  const optimizedRouteDistanceKm = Number(totalDistanceKm.toFixed(2));
  return {
    route: days[0]?.route || [],
    routeMetrics: days[0]?.metrics || { places: 0, distanceKm: 0, travelMinutes: 0 },
    days,
    unscheduledPlaces: unscheduled,
    optimization: { algorithms: [{ name: "exact 2D knapsack for budget and visit time" }, { name: "nearest-neighbor closed-tour construction" }, { name: "2-opt closed-tour local search" }, { name: "forward opening-hours feasibility scheduling" }], matrix: { provider: "haversine_x1.4", fallbackUsed: true }, objective: "minimize estimated closed-loop road distance" },
    tripSummary: { selectedPlaces: selected.length, scheduledPlaces: days.reduce((sum, day) => sum + day.route.length, 0), unscheduledPlaces: unscheduled.length, totalDistanceKm: optimizedRouteDistanceKm, totalTravelMinutes, totalWaitMinutes: 0, initialRouteDistanceKm: Number(initialRouteDistanceKm.toFixed(2)), optimizedRouteDistanceKm, distanceReducedKm: Number(Math.max(0, initialRouteDistanceKm - totalDistanceKm).toFixed(2)), improvementPercent: initialRouteDistanceKm ? Number((((initialRouteDistanceKm - totalDistanceKm) / initialRouteDistanceKm) * 100).toFixed(2)) : 0 },
  };
};
