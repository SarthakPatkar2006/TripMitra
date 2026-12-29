import test from "node:test";
import assert from "node:assert/strict";
import { distanceKm, personalizeRecommendations } from "../Src/Services/personalizeRecommendations.service.js";

test("distance handles missing coordinates and identical points", () => {
  assert.equal(distanceKm({}, { latitude: 1, longitude: 2 }), null);
  assert.equal(distanceKm({ latitude: 1, longitude: 2 }, { latitude: 1, longitude: 2 }), 0);
});

test("recommendations favor matching, affordable nearby places", () => {
  const places = [
    { name: "Distant museum", categories: ["museum"], latitude: 19, longitude: 74, average_cost: 900, estimated_duration: 120, score: 20 },
    { name: "Hill hiking trail", categories: ["trail"], latitude: 18.5, longitude: 73.8, average_cost: 100, estimated_duration: 60, score: 20 },
  ];
  const result = personalizeRecommendations(places, { tripType: "adventure", budget: 1000, totalDays: 2,
    travelStyle: "relaxed", destination: { latitude: 18.5, longitude: 73.8 } });
  assert.equal(result[0].name, "Hill hiking trail");
  assert.ok(result[0].recommendationReasons.some((reason) => reason.includes("adventure")));
  assert.equal(result[0].distanceFromDestinationKm, 0);
});
