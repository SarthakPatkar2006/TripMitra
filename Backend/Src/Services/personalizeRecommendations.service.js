import { classifyPlace, cleanPlaceText, deduplicateRecommendedPlaces } from "./placeSuitability.mjs";
import { estimateDuration } from "./durationEstimator.service.js";
import { TRIP_TYPE_KEYWORDS } from "../Utils/plannerKeywords.js";

const radians = (degrees) => degrees * Math.PI / 180;

export function distanceKm(a, b) {
  const valid = (point) => point && point.latitude != null && point.longitude != null &&
    Number.isFinite(Number(point.latitude)) && Number.isFinite(Number(point.longitude)) &&
    Math.abs(Number(point.latitude)) <= 90 && Math.abs(Number(point.longitude)) <= 180;
  if (!valid(a) || !valid(b)) return null;
  const lat1 = radians(Number(a.latitude));
  const lat2 = radians(Number(b.latitude));
  const dLat = lat2 - lat1;
  const dLon = radians(Number(b.longitude) - Number(a.longitude));
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(Math.min(1, h)), Math.sqrt(Math.max(0, 1 - h)));
}

export function personalizeRecommendations(places, trip) {
  const days = Math.max(1, Number(trip.totalDays) || 1);
  const dailyMinutes = trip.travelStyle === "relaxed" ? 300 : trip.travelStyle === "packed" ? 600 : 480;
  const keywords = TRIP_TYPE_KEYWORDS[trip.tripType] || [];
  return places.map((place) => {
    const text = [place.name, place.category, ...(place.categories || [])].join(" ").toLowerCase();
    const matches = keywords.filter((word) => text.includes(word));
    const distance = distanceKm(place, trip.destination);
    const originDistance = distanceKm(place, trip.origin);
    const duration = Number(place.estimated_duration) || 60;
    const score = (Number(place.score) || 0) + Math.min(matches.length, 3) * 8
      - (distance === null ? 0 : Math.min(distance, 100) * 0.35)
      + (duration <= dailyMinutes / 2 ? 3 : 0);
    const reasons = [];
    if (matches.length) reasons.push(`Matches your ${trip.tripType} interests`);
    if (distance !== null) reasons.push(`About ${distance.toFixed(1)} km from the destination center (straight line)`);
    if (duration <= dailyMinutes / 2) reasons.push("Fits your travel pace");
    return { ...place, score, distanceFromDestinationKm: distance === null ? null : Number(distance.toFixed(1)),
      distanceFromOriginKm: originDistance === null ? null : Number(originDistance.toFixed(1)), recommendationReasons: reasons };
  }).sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}

// Enrich only with local estimates. No external image or encyclopedia lookup.
export function prepareRecommendations(places, trip) {
  const enriched = places.flatMap((place) => {
    place = { ...place, name: cleanPlaceText(place.name), formatted: cleanPlaceText(place.formatted) };
    const suitability = classifyPlace(place);
    if (!suitability.recommend) return [];
    const categories = place.categories || [];
    const text = [place.name, ...categories].join(" ").toLowerCase();
    const matches = (TRIP_TYPE_KEYWORDS[trip.tripType] || []).filter((word) => text.includes(word));
    return [{ ...place, category: categories[0] || "attraction",
      accessStatus: suitability.accessStatus,
      openingHoursByWeekday: suitability.openingHoursByWeekday,
      estimated_duration: estimateDuration(categories),
      score: 10 + Math.min(matches.length, 3) * 5 }];
  });
  return personalizeRecommendations(deduplicateRecommendedPlaces(enriched), trip).map((place) => ({
    ...place, estimatedDuration: place.estimated_duration,
  }));
}

