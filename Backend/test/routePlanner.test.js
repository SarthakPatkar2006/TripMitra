import test from "node:test";
import assert from "node:assert/strict";
import { estimatedRoadKm, generatePlan, nearestNeighbor, twoOptRoundTrip } from "../Src/Algorithms/routePlanner.js";

const start = { latitude: 18.5204, longitude: 73.8567 };
const places = [
  { name: "A", latitude: 18.5304, longitude: 73.8567, estimatedDuration: 60, average_cost: 100, opening_time: "09:00", closing_time: "18:00", rating: 4 },
  { name: "B", latitude: 18.5404, longitude: 73.8567, estimatedDuration: 60, average_cost: 100, opening_time: "09:00", closing_time: "18:00", rating: 4 },
  { name: "C", latitude: 18.5504, longitude: 73.8567, estimatedDuration: 60, average_cost: 100, opening_time: "09:00", closing_time: "18:00", rating: 4 },
];

const loopDistance = (route) => route.reduce(
  (sum, place, index) => sum + estimatedRoadKm(index ? route[index - 1] : start, place),
  route.length ? estimatedRoadKm(route[route.length - 1], start) : 0
);

test("2-opt never worsens the nearest-neighbor closed tour", () => {
  const initial = nearestNeighbor(start, places);
  const optimized = twoOptRoundTrip(start, initial);
  assert.ok(loopDistance(optimized) <= loopDistance(initial) + 1e-9);
});

test("planner creates day schedules and reports budget exclusions", () => {
  const plan = generatePlan({ attractions: places, start, totalDays: 1, dailyTimeLimit: 480, maxBudget: 200, dayStartTime: "09:00", dayEndTime: "20:00" });
  assert.equal(plan.days.length, 1);
  assert.equal(plan.route.length, 2);
  assert.equal(plan.routeMetrics.places, 2);
  assert.equal(plan.days[0].route.length, 2);
  assert.equal(plan.unscheduledPlaces.length, 1);
  assert.equal(plan.optimization.matrix.provider, "haversine_x1.4");
});

test("planner schedules catalog places without ratings or scores", () => {
  const plan = generatePlan({ attractions: [{ name: "Catalog place", latitude: 18.53, longitude: 73.86, estimatedDuration: 60, average_cost: 0, opening_time: "09:00", closing_time: "18:00" }], start, totalDays: 1, dailyTimeLimit: 480, maxBudget: 1000 });
  assert.equal(plan.days[0].route.length, 1);
});
