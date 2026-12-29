import test from "node:test";
import assert from "node:assert/strict";
import { classifyPlace, cleanPlaceText, deduplicateRecommendedPlaces, parseWeeklyHours } from "../Src/Services/placeSuitability.mjs";

test("parses weekly hours and closures", () => {
  const hours = parseWeeklyHours("Mo-Fr 10:00-18:00; Sa 11:00-15:00; Su off");
  assert.deepEqual(hours[0], [["10:00", "18:00"]]);
  assert.deepEqual(hours[5], [["11:00", "15:00"]]);
  assert.deepEqual(hours[6], []);
  assert.equal(parseWeeklyHours("sunrise-sunset"), null);
  assert.equal(Object.keys(parseWeeklyHours("24/7")).length, 7);
});

test("filters risky places and marks institutional place uncertain", () => {
  assert.equal(classifyPlace({ name: "Tower of Silence" }).recommend, false);
  assert.equal(classifyPlace({ name: "Museum", rawProperties: { access: "private" } }).recommend, false);
  assert.equal(classifyPlace({ name: "Takshashila", categories: ["education.university"] }).recommend, false);
  assert.equal(classifyPlace({ name: "Shaniwar Wada", categories: ["tourism.attraction"] }).recommend, true);
  assert.equal(classifyPlace({ name: "Unknown Place", categories: ["tourism.attraction"] }).accessStatus, "needs_review");
});

test("cleans encoded text and deduplicates only same nearby place", () => {
  assert.equal(cleanPlaceText("&#xA;Mahatma Phule Vastu Sangrahalaya"), "Mahatma Phule Vastu Sangrahalaya");
  const items = [
    { name: "Parvati", latitude: 18.50, longitude: 73.85 },
    { name: "Parvati Hill", latitude: 18.501, longitude: 73.851 },
    { name: "Parvati Museum", latitude: 18.50, longitude: 73.85 },
    { name: "Parvati", latitude: 18.52, longitude: 73.90 },
  ];
  assert.equal(deduplicateRecommendedPlaces(items).length, 3);
});


