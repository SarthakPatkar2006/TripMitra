import Trip from "../Models/Trip.js";
import TripMember from "../Models/TripMember.js";
import Itinerary from "../Models/Itinerary.js";
import Activity from "../Models/Activity.js";
import { resolveDestination } from "../Services/geocode.service.js";
import { fetchCandidatePlaces } from "../Services/retrieval.service.js";
import { deduplicatePlaces } from "../Services/deduplicate.service.js";
import { rankPlaces, getMostSpecificCategory } from "../Services/ranking.service.js";
import axios from "axios"; // used for the Python optimizer call
import { filterPlaces } from "../Services/plannerFilter.service.js";
const getUserId = (req) => req.user._id || req.user.id;

const getDailyTimeLimit = (travelStyle) => {
  if (travelStyle === "packed") return 600;
  if (travelStyle === "relaxed") return 300;
  return 480;
};

const getSearchRadius = (totalDays) => {
  if (totalDays <= 1) return 25000;
  if (totalDays <= 3) return 20000;
  if (totalDays <= 6) return 30000;
  return 45000;
};

const userCanAccessTrip = async (trip, userId) => {
  if (trip.owner.toString() === userId.toString()) {
    return true;
  }

  const membership = await TripMember.findOne({
    tripId: trip._id,
    userId,
    status: "accepted"
  });

  return Boolean(membership);
};

// Point 5: attractions-per-day scales with pool size instead of a hardcoded 3
const buildFallbackItinerary = (attractions, totalDays) => {
  const days = [];
  let cursor = 0;
  const perDay = Math.max(1, Math.ceil(attractions.length / totalDays));

  for (let dayNumber = 1; dayNumber <= totalDays; dayNumber += 1) {
    const route = attractions.slice(cursor, cursor + perDay).map((attraction) => ({
      name: attraction.name,
      latitude: attraction.latitude,
      longitude: attraction.longitude,
      average_cost: attraction.average_cost,
      estimated_duration: attraction.estimated_duration,
      rating: attraction.rating,
      categories: attraction.categories,
      has_wiki_link: attraction.has_wiki_link,
      formatted: attraction.formatted
    }));
    days.push({ dayNumber, route });
    cursor += perDay;
  }

  return { days };
};

const AVG_SPEED_KMH = 25.0;

const haversineDistanceKm = (lat1, lon1, lat2, lon2) => {
  const R = 6371.0;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

const applyTimeSlots = (route, startLat, startLon) => {
  const slots = [];
  let cursor = 8 * 60;
  let currentLat = startLat;
  let currentLon = startLon;

  const formatTime = (minutes) => {
    const h = Math.floor(minutes / 60) % 24;
    const m = minutes % 60;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  };

  slots.push({ time: formatTime(cursor), label: "Breakfast", isMeal: true });
  cursor += 60;

  route.forEach((place, idx) => {
    const distKm = haversineDistanceKm(currentLat, currentLon, place.latitude, place.longitude);
    const travelMinutes = Math.round((distKm / AVG_SPEED_KMH) * 60);

    cursor += travelMinutes;
    slots.push({ time: formatTime(cursor), label: place.name, place, isMeal: false });
    cursor += place.estimated_duration || 60;

    currentLat = place.latitude;
    currentLon = place.longitude;

    if (idx === Math.min(1, route.length - 1)) {
      if (cursor < 13 * 60) cursor = 13 * 60;
      slots.push({ time: formatTime(cursor), label: "Lunch", isMeal: true });
      cursor += 60;
    }
  });

  if (cursor < 18 * 60) cursor = 18 * 60;
  slots.push({ time: formatTime(cursor), label: "Tea", isMeal: true });
  cursor += 30;

  if (cursor < 19 * 60 + 30) cursor = 19 * 60 + 30;
  slots.push({ time: formatTime(cursor), label: "Dinner", isMeal: true });

  return slots;
};

export const getTripItinerary = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = getUserId(req);

    const existingDays = await Itinerary.find({ tripId: id }).sort({ dayNumber: 1 });
    if (existingDays.length > 0) {
      const fullItinerary = await Promise.all(
        existingDays.map(async (day) => {
          const activities = await Activity.find({ itineraryId: day._id }).sort({ createdAt: 1 });
          return { ...day.toObject(), activities };
        })
      );

      return res.status(200).json({
        success: true,
        days: fullItinerary
      });
    }

    const trip = await Trip.findById(id);
    if (!trip) {
      return res.status(404).json({ message: "Trip not found" });
    }

    const hasAccess = await userCanAccessTrip(trip, userId);
    if (!hasAccess) {
      return res.status(403).json({ message: "You are not authorized to generate this itinerary" });
    }

    console.log("Geocoding destination:", trip.destination);

    const resolved = await resolveDestination(trip.destination);
    if (!resolved) {
      return res.status(400).json({ message: "Could not find that destination on the map" });
    }

    const cityLat = resolved.latitude;
    const cityLon = resolved.longitude;

    // Point 1: result_type dropped, it doesn't exist on the geocode response
    console.log("Geocode match:", {
      query: trip.destination,
      matched: resolved.formatted,
      lat: cityLat,
      lon: cityLon
    });

    const startDate = new Date(trip.startDate);
    const endDate = new Date(trip.endDate);
    const totalDays = Math.ceil((endDate - startDate) / (1000 * 60 * 60 * 24)) + 1;

    const searchRadius = getSearchRadius(totalDays);

    const places = await fetchCandidatePlaces({
      latitude: cityLat,
      longitude: cityLon,
      tripType: trip.tripType,
      radius: searchRadius
    });

   const uniquePlaces = deduplicatePlaces(places);
const filteredPlaces = filterPlaces(
    uniquePlaces,
    trip.tripType
);

const placesForRanking =
    filteredPlaces.length >= 15
        ? filteredPlaces
        : uniquePlaces;

console.log(
    `Using ${placesForRanking.length} places for ranking`
);

const rankedPlaces = rankPlaces(
    placesForRanking,
    trip.tripType,
    trip.budget
);

    // Point 8: keep a larger candidate pool before the final cut, so the
    // optimizer has more to work with than just the top 40 by score alone
    const candidatePool = rankedPlaces.slice(
    0,
    Math.min(100, rankedPlaces.length)
);

    // Point 3: guard against malformed places reaching Python, not just low scores
    const realAttractions = candidatePool
      .filter((p) => {
        if (!p.name) return false;
        if (typeof p.latitude !== "number" || typeof p.longitude !== "number") return false;
        return p.score >= 40;
      })
      .slice(0, 40);

    if (realAttractions.length === 0) {
      return res.status(400).json({ message: "No attractions found near this destination" });
    }

    // Point 9: Python only ever sees the fields ranking.service already
    // computes — no raw retrieval fields leak into the payload
   // Point 9 (updated): send the full ranked-place shape so the optimizer
    // can pick up formatted/categories/has_wiki_link later without another
    // API change. Still nothing from raw retrieval leaks through — every
    // field here comes from ranking.service.js's output.
   const pythonPayload = {
  preferences: {
    max_budget: trip.budget,
    interests: [trip.tripType]
  },

  attractions: realAttractions,

  start_latitude: cityLat,
  start_longitude: cityLon,
  total_days: totalDays,
  daily_time_limit: getDailyTimeLimit(trip.travelStyle)
};
    let generatedPlan;

    try {
      const engineUrl = process.env.OPTIMIZER_URL || "http://localhost:8000/generate-plan";
      // Point 4: 15s was tight for 40 attractions worth of optimization
      const pythonResponse = await axios.post(engineUrl, pythonPayload, { timeout: 25000 });
      generatedPlan = pythonResponse.data;
    } catch (engineError) {
      console.warn("Python optimizer unavailable, using fallback itinerary:", engineError.message);
      generatedPlan = buildFallbackItinerary(realAttractions, totalDays);
    }

    const finalItinerary = [];

    for (const dayData of generatedPlan.days || []) {
      const currentDayDate = new Date(trip.startDate);
      currentDayDate.setDate(currentDayDate.getDate() + (dayData.dayNumber - 1));

      const newDay = await Itinerary.create({
        tripId: trip._id,
        dayNumber: dayData.dayNumber,
        date: currentDayDate
      });

      const dayActivities = [];
      const timeSlots = applyTimeSlots(dayData.route || [], cityLat, cityLon);

      for (const slot of timeSlots) {
        if (slot.isMeal) {
          const newActivity = await Activity.create({
            itineraryId: newDay._id,
            title: slot.label,
            category: "meal",
            location: "TBD",
            description: `Scheduled ${slot.label.toLowerCase()} break at ${slot.time}.`,
            estimatedCost: slot.label === "Breakfast" || slot.label === "Tea" ? 100 : 300
          });
          dayActivities.push(newActivity);
          continue;
        }

        const place = slot.place;
        const specificCategory = getMostSpecificCategory(place.categories || [place.category]);
        // Point 7: friendly category for storage, dotted path only for the description
        const friendlyCategory = specificCategory
          .split(".")
          .pop()
          .replaceAll("_", " ");

        const newActivity = await Activity.create({
          itineraryId: newDay._id,
          title: place.name,
          category: friendlyCategory,
          // Point 6: prefer a human-readable address when we have one
          location: place.formatted ?? `${place.latitude.toFixed(4)}, ${place.longitude.toFixed(4)}`,
          description: `Scheduled at ${slot.time}. Estimated ${place.estimated_duration} min visit. Category: ${specificCategory.replace(/\./g, " > ")}.`,
          estimatedCost: place.average_cost
        });

        dayActivities.push(newActivity);
      }

      finalItinerary.push({
        ...newDay.toObject(),
        activities: dayActivities
      });
    }

    res.status(200).json({
      success: true,
      days: finalItinerary
    });
  } catch (error) {
    console.error("Planner Engine Error:", error);
    res.status(500).json({ message: "Itinerary generation failed" });
  }
};

export const generatePlan = getTripItinerary;