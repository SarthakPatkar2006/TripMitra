import Trip from "../Models/Trip.js";
import TripMember from "../Models/TripMember.js";
import Itinerary from "../Models/Itinerary.js";
import Activity from "../Models/Activity.js";
import mongoose from "mongoose";
import { resolveDestination } from "../Services/geocode.service.js";
import { deduplicatePlaces } from "../Services/deduplicate.service.js";
import { rankPlaces, getMostSpecificCategory } from "../Services/ranking.service.js";
import axios from "axios"; // used for the Python optimizer call
import { filterPlaces } from "../Services/plannerFilter.service.js";
import { generatePlaceSummary } from "../Services/aiSummary.service.js";
import { estimateCost } from "../Services/costEstimator.service.js";
import { estimateDuration } from "../Services/durationEstimator.service.js";
import { getPlaceImage } from "../Services/image.service.js";
import {extractAIReplanIntent} from "../Services/aiReplanIntent.service.js";
import {
  extractAICopilotIntent,
} from "../Services/aiReplanIntent.service.js";

import {
  fetchHybridCandidatePlaces,
} from "../Services/placeRetrievalOrchestrator.service.js";

import {
  fetchNearbyPlaces,
} from "../Services/retrieval.service.js";
const getUserId = (req) => req.user?._id || req.user?.id || null;
const getDailyTimeLimit = (travelStyle) => {
  if (travelStyle === "packed") return 600;
  if (travelStyle === "relaxed") return 300;
  return 480;
};
const estimateDiscoveryCost = (
  placeType
) => {
  const costs = {
    restaurant: 500,
    cafe: 300,
    food_stall: 150,
    fast_food: 250,
    hotel: 2500,
    accommodation: 2000,
    shopping: 500,
    attraction: 200,
  };

  return (
    costs[placeType] ??
    300
  );
};

// Cutoff used when scheduling a new activity so we never wrap an
// insertion into the next calendar day.
const DAY_END_MINUTES = 24 * 60; // 1440

const normalizeTitle = (title) =>
  String(title || "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ");

function timeToMinutes(time) {
  if (
    !time ||
    typeof time !== "string" ||
    !time.includes(":")
  ) {
    return null;
  }

  const [hours, minutes] =
    time.split(":").map(Number);

  if (
    !Number.isFinite(hours) ||
    !Number.isFinite(minutes)
  ) {
    return null;
  }

  return hours * 60 + minutes;
}


function minutesToTime(totalMinutes) {
  const normalized =
    ((Math.round(totalMinutes) % 1440) + 1440) % 1440;

  const hours =
    Math.floor(normalized / 60);

  const minutes =
    normalized % 60;

  return `${String(hours).padStart(2, "0")}:${String(
    minutes
  ).padStart(2, "0")}`;
}


function calculateDistanceKm(
  lat1,
  lon1,
  lat2,
  lon2
) {
  const R = 6371;

  const toRadians = (value) =>
    value * Math.PI / 180;

  const dLat =
    toRadians(lat2 - lat1);

  const dLon =
    toRadians(lon2 - lon1);

  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(dLon / 2) ** 2;

  const c =
    2 *
    Math.atan2(
      Math.sqrt(a),
      Math.sqrt(1 - a)
    );

  return R * c;
}


function estimateTravelMinutes(
  distanceKm
) {
  const AVG_CITY_SPEED_KMH = 25;

  return Math.max(
    5,
    Math.ceil(
      (distanceKm / AVG_CITY_SPEED_KMH) * 60
    )
  );
}
const estimateDiscoveryDuration = (
  placeType
) => {
  const durations = {
    restaurant: 75,
    cafe: 45,
    food_stall: 30,
    fast_food: 45,
    hotel: 60,
    accommodation: 60,
    shopping: 90,
    attraction: 90,
  };

  return (
    durations[placeType] ??
    60
  );
};
const getActivityCostTotal = (activities = []) =>
  activities.reduce(
    (total, activity) =>
      total + Number(activity.estimatedCost || 0),
    0
  );


const isMealActivity = (activity) =>
  activity.category === "meal";


const buildLockedActivityPayload = (activity) => ({
  activity_id: activity._id.toString(),

  name: activity.title,

  latitude:
    activity.coordinates?.latitude ?? null,

  longitude:
    activity.coordinates?.longitude ?? null,

  average_cost:
    Number(activity.estimatedCost || 0),

  estimated_duration:
    Number(activity.estimatedDuration || 60),

  category:
    activity.category || null,

  categories:
    activity.category
      ? [activity.category]
      : [],

  formatted:
    activity.location || null,
});


const sanitizeOptimizerAttraction = (place) => ({
  name: place.name,

  category:
    place.category || null,

  categories:
    Array.isArray(place.categories)
      ? place.categories
      : [],

  average_cost:
    Number(
      place.average_cost ??
      estimateCost(place.categories || [])
    ),

  estimated_duration:
    Number(
      place.estimated_duration ??
      estimateDuration(place.categories || [])
    ),

  rating:
    Number(place.rating || 0),

  has_wiki_link:
    Boolean(place.has_wiki_link),

  popularity:
    Number(place.popularity || 0),

  score:
    Number(place.score || 0),

  formatted:
    place.formatted ||
    place.address ||
    null,

  latitude:
    Number(place.latitude),

  longitude:
    Number(place.longitude),
});


const createReplanExplanation = ({
  constraints,
  beforeActivities,
  afterRoute,
  lockedCount,
}) => {
  const beforeCost =
    getActivityCostTotal(beforeActivities);

  const afterCost =
    afterRoute.reduce(
      (total, place) =>
        total +
        Number(place.average_cost || 0),
      0
    );

  const changes = [];

  if (constraints.budgetMultiplier < 1) {
    changes.push(
      `reduced the planning budget target to ${Math.round(
        constraints.budgetMultiplier * 100
      )}% of the original daily allocation`
    );
  }

  if (constraints.minimizeTravel) {
    changes.push(
      "increased the penalty for longer travel legs"
    );
  }

  if (constraints.pace === "relaxed") {
    changes.push(
      "reduced the effective daily activity load"
    );
  }

  if (
    constraints.preferredCategories.length > 0
  ) {
    changes.push(
      `prioritized ${constraints.preferredCategories.join(
        ", "
      )} experiences`
    );
  }

  if (lockedCount > 0) {
    changes.push(
      `preserved ${lockedCount} locked ${
        lockedCount === 1
          ? "activity"
          : "activities"
      }`
    );
  }

  return {
    summary:
      changes.length > 0
        ? `TripMitra ${changes.join(", ")}.`
        : "TripMitra regenerated the day using current trip constraints.",

    beforeCost,

    afterCost,

    estimatedSavings:
      Math.max(0, beforeCost - afterCost),

    beforeActivityCount:
      beforeActivities.filter(
        (activity) => !isMealActivity(activity)
      ).length,

    afterActivityCount:
      afterRoute.length,

    lockedActivitiesPreserved:
      lockedCount,
  };
};
const getSearchRadius = (totalDays) => {
  if (totalDays <= 1) return 25000;
  if (totalDays <= 3) return 20000;
  if (totalDays <= 6) return 30000;
  return 45000;
};

// const userCanAccessTrip = async (trip, userId) => {
//   if (!userId) {
//     return false;
//   }

//   if (trip.owner.toString() === userId.toString()) {
//     return true;
//   }

//   const membership = await TripMember.findOne({
//     tripId: trip._id,
//     userId,
//     status: "accepted"
//   });

//   return Boolean(membership);
// };

// Point 5: attractions-per-day scales with pool size instead of a hardcoded 3
const userCanAccessTrip = async (trip, userId) => {
  if (!userId || !trip) {
    return false;
  }

  const normalizedUserId =
    userId.toString();

  // Owner access
  if (
    trip.owner &&
    trip.owner.toString() === normalizedUserId
  ) {
    return true;
  }

  // Accepted members are represented by
  // existence of a TripMember document.
  const membership =
    await TripMember.exists({
      tripId: trip._id,
      userId,
    });

  return Boolean(membership);
};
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

// Point 11: hardened against invalid/missing coordinates so a malformed
// optimizer response can't turn the whole timeline into NaN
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
    const placeLat = Number(place.latitude);
    const placeLon = Number(place.longitude);

    const hasValidCoordinates =
      Number.isFinite(placeLat) &&
      Number.isFinite(placeLon) &&
      Number.isFinite(Number(currentLat)) &&
      Number.isFinite(Number(currentLon));

    const travelMinutes = hasValidCoordinates
      ? Math.max(
          0,
          Math.round(
            (haversineDistanceKm(
              Number(currentLat),
              Number(currentLon),
              placeLat,
              placeLon
            ) /
              AVG_SPEED_KMH) *
              60
          )
        )
      : 0;

    cursor += travelMinutes;
    slots.push({ time: formatTime(cursor), label: place.name, place, isMeal: false });
    cursor += place.estimated_duration || 60;

    if (hasValidCoordinates) {
      currentLat = placeLat;
      currentLon = placeLon;
    }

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
export const getPlaceSummary = async (req, res) => {
  try {
    const { destination, tripType, place } = req.body;

    if (!destination || !tripType || !place) {
      return res.status(400).json({
        success: false,
        message: "Missing required fields.",
      });
    }

    const summary = await generatePlaceSummary({
      destination,
      tripType,
      place,
    });

    return res.status(200).json({
      success: true,
      summary,
    });

  } catch (error) {
    console.error("AI Summary Error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to generate AI summary.",
    });
  }
};

export const createAITrip = async (req, res) => {
  try {
    const { id } = req.params;
    const { selectedPlaces = [] } = req.body;
    const userId = getUserId(req);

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

  const retrievalResult =
  await fetchHybridCandidatePlaces({
    latitude: cityLat,
    longitude: cityLon,
    tripType: trip.tripType,
    radius: searchRadius,
  });


    if (
      !retrievalResult.success ||
      !Array.isArray(
        retrievalResult.places
      ) ||
      retrievalResult.places.length === 0
    ) {
      return res.status(400).json({
        success: false,
        message:
          "No valid places were found for itinerary generation.",
      });
    }


    const places =
      retrievalResult.places;


    console.log(
      "AI trip retrieval:",
      {
        strategy:
          retrievalResult.strategy,

        providersUsed:
          retrievalResult.providersUsed,

        cacheHit:
          retrievalResult.cache?.hit ??
          false,

        placeCount:
          places.length,
      }
    );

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

    const candidatePool = rankedPlaces.slice(
      0,
      Math.min(100, rankedPlaces.length)
    );

    const autoSelectedPlaces = candidatePool
      .filter((p) => {
        if (!p.name) return false;
        if (
          typeof p.latitude !== "number" ||
          typeof p.longitude !== "number"
        )
          return false;

        return p.score >= 40;
      })
      .slice(0, 40);

    const sanitizedSelectedPlaces = selectedPlaces.filter(
      (place) =>
        place.name &&
        typeof place.latitude === "number" &&
        typeof place.longitude === "number"
    );

    const realAttractions =
      sanitizedSelectedPlaces.length > 0
        ? sanitizedSelectedPlaces
        : autoSelectedPlaces;
    if (!realAttractions.length) {
      return res.status(400).json({
        success: false,
        message: "No valid attractions available to generate itinerary."
      });
    }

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
      const pythonResponse = await axios.post(engineUrl, pythonPayload, { timeout: 25000 });
      generatedPlan = pythonResponse.data;
    } catch (engineError) {
      console.warn("Python optimizer unavailable, using fallback itinerary:", engineError.message);
      generatedPlan = buildFallbackItinerary(realAttractions, totalDays);
    }

    if (!generatedPlan?.days?.length) {
      return res.status(502).json({
        success: false,
        message: "AI planner returned an empty plan. Existing itinerary was not changed."
      });
    }

    const itineraryDocs = [];
    const activityDocsByDay = [];

    for (const dayData of generatedPlan.days) {
      const currentDayDate = new Date(trip.startDate);
      currentDayDate.setDate(currentDayDate.getDate() + (dayData.dayNumber - 1));

      const itineraryId = new mongoose.Types.ObjectId();

      itineraryDocs.push({
        _id: itineraryId,
        tripId: trip._id,
        dayNumber: dayData.dayNumber,
        date: currentDayDate
      });

      const dayActivityDocs = [];
      const timeSlots = applyTimeSlots(dayData.route || [], cityLat, cityLon);

      for (const slot of timeSlots) {
        if (slot.isMeal) {
          dayActivityDocs.push({
            itineraryId,
            title: slot.label,
            category: "meal",
            location: "TBD",
            description: `Scheduled ${slot.label.toLowerCase()} break at ${slot.time}.`,
            estimatedCost: slot.label === "Breakfast" || slot.label === "Tea" ? 100 : 300
          });
          continue;
        }

        const place = slot.place;
        const specificCategory = getMostSpecificCategory(place.categories || [place.category]);
        const friendlyCategory = specificCategory
          .split(".")
          .pop()
          .replaceAll("_", " ");

        const duration =
          Number(place.estimated_duration) || 60;

        const [startHour, startMinute] =
          slot.time.split(":").map(Number);

        const startTotalMinutes =
          startHour * 60 + startMinute;

        const endTotalMinutes =
          startTotalMinutes + duration;

        const formatActivityTime = (minutes) => {
          const normalized =
            ((minutes % 1440) + 1440) % 1440;

          const hours =
            Math.floor(normalized / 60);

          const mins =
            normalized % 60;

          return `${String(hours).padStart(2, "0")}:${String(
            mins
          ).padStart(2, "0")}`;
        };

        dayActivityDocs.push({
          itineraryId,

          title: place.name,

          category: friendlyCategory,

          location:
            place.formatted ??
            `${place.latitude.toFixed(4)}, ${place.longitude.toFixed(4)}`,

          coordinates: {
            latitude: place.latitude,
            longitude: place.longitude,
          },

          description:
            `Estimated ${duration} min visit. ` +
            `Category: ${specificCategory.replace(/\./g, " > ")}.`,

          startTime: slot.time,

          endTime:
            formatActivityTime(endTotalMinutes),

          estimatedCost:
            Number(place.average_cost) || 0,

          estimatedDuration:
            duration,

          rating:
            Number(place.rating) || 0,

          source: "Geoapify",
        });
      }

      activityDocsByDay.push(dayActivityDocs);
    }

    const session = await mongoose.startSession();
    let finalItinerary = [];

    try {
      await session.withTransaction(async () => {
        const oldItineraryIds = (
          await Itinerary.find({ tripId: trip._id }, { _id: 1 }).session(session)
        ).map((day) => day._id);

        if (oldItineraryIds.length) {
          await Activity.deleteMany(
            { itineraryId: { $in: oldItineraryIds } },
            { session }
          );
          await Itinerary.deleteMany({ tripId: trip._id }, { session });
        }

        await Itinerary.insertMany(itineraryDocs, { session });

        const allActivityDocs = activityDocsByDay.flat();
        const insertedActivities = allActivityDocs.length
          ? await Activity.insertMany(allActivityDocs, { session })
          : [];

        const activitiesByItineraryId = new Map();
        for (const activity of insertedActivities) {
          const key = activity.itineraryId.toString();
          if (!activitiesByItineraryId.has(key)) activitiesByItineraryId.set(key, []);
          activitiesByItineraryId.get(key).push(activity);
        }

        finalItinerary = itineraryDocs.map((day) => ({
          ...day,
          activities: activitiesByItineraryId.get(day._id.toString()) || [],
        }));

        await Trip.findByIdAndUpdate(
          trip._id,
          {
            aiGenerated: true,
            plannerVersion: "v2",
            tripSummary: generatedPlan.tripSummary ?? "",
            aiScore: generatedPlan.tripScore ?? 0,
          },
          { session }
        );
      });
    } catch (transactionError) {
      console.error("AI trip creation transaction failed:", transactionError);
      return res.status(500).json({
        success: false,
        message: "Failed to save the generated itinerary. Existing itinerary was not changed.",
      });
    } finally {
      await session.endSession();
    }

    res.status(201).json({
      success: true,
      message: "AI Trip created successfully.",
      tripId: trip._id,
      days: finalItinerary,
    });
  } catch (error) {
    console.error("Planner Engine Error:", error);
    res.status(500).json({ message: "Itinerary generation failed" });
  }
};
export const getRecommendations = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = getUserId(req);

    const trip = await Trip.findById(id);

    if (!trip) {
      return res.status(404).json({
        success: false,
        message: "Trip not found",
      });
    }

    const hasAccess = await userCanAccessTrip(trip, userId);

    if (!hasAccess) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to access this trip.",
      });
    }

    const resolved = await resolveDestination(trip.destination);

    if (!resolved) {
      return res.status(400).json({
        success: false,
        message: "Could not resolve destination.",
      });
    }

    const cityLat = resolved.latitude;
    const cityLon = resolved.longitude;

    const startDate = new Date(trip.startDate);
    const endDate = new Date(trip.endDate);

    const totalDays =
      Math.ceil(
        (endDate - startDate) /
          (1000 * 60 * 60 * 24)
      ) + 1;

    const searchRadius =
      getSearchRadius(totalDays);

    const retrievalResult =
  await fetchHybridCandidatePlaces({
    latitude: cityLat,
    longitude: cityLon,
    tripType: trip.tripType,
    radius: searchRadius,
  });


    if (
      !retrievalResult.success ||
      !Array.isArray(
        retrievalResult.places
      ) ||
      retrievalResult.places.length === 0
    ) {
      return res.status(200).json({
        success: true,

        page: 1,
        limit:
          Number(
            req.query.limit || 20
          ),

        total: 0,
        totalPages: 0,
        hasNext: false,
        hasPrevious: false,

        trip: {
          id: trip._id,
          destination:
            trip.destination,
          tripType:
            trip.tripType,
          budget:
            trip.budget,
          totalDays,
        },

        recommendations: [],

        retrieval: {
          strategy:
            retrievalResult.strategy,

          providersUsed:
            retrievalResult.providersUsed,

          cacheHit:
            retrievalResult.cache?.hit ??
            false,
        },
      });
    }


    const places =
      retrievalResult.places;

    const uniquePlaces =
      deduplicatePlaces(places);

    const filteredPlaces =
      filterPlaces(
        uniquePlaces,
        trip.tripType
      );

    const placesForRanking =
      filteredPlaces.length >= 15
        ? filteredPlaces
        : uniquePlaces;

    const rankedPlaces =
      rankPlaces(
        placesForRanking,
        trip.tripType,
        trip.budget
      );

    const page = Number(req.query.page || 1);
    const limit = Number(req.query.limit || 20);

    const validPlaces = await Promise.all(
      rankedPlaces
        .filter(
          (place) =>
            place.name &&
            typeof place.latitude === "number" &&
            typeof place.longitude === "number"
        )
        .sort((a, b) => b.score - a.score)
        .map(async (place) => ({
          id: place.place_id ?? `${place.latitude}_${place.longitude}`,

          destination: trip.destination,
          tripType: trip.tripType,

          name: place.name,

          category: place.category,

          rating: place.rating ?? null,

          formatted:
            place.formatted ??
            place.address ??
            "Address unavailable",

          latitude: place.latitude,
          longitude: place.longitude,

          image: await getPlaceImage(place.name),

          estimatedCost:
            place.average_cost ??
            estimateCost(place.categories),

          estimatedDuration:
            place.estimated_duration ??
            estimateDuration(place.categories),

          score: place.score,

          categories: place.categories,

          has_wiki_link: place.has_wiki_link,
        }))
    );

    const start = (page - 1) * limit;
    const end = start + limit;
    const recommendations = validPlaces.slice(start, end);

    const totalPages = Math.ceil(validPlaces.length / limit);

    return res.status(200).json({
      success: true,

      page,
      limit,

      total: validPlaces.length,
      totalPages,

      hasNext: page < totalPages,
      hasPrevious: page > 1,

      trip: {
        id: trip._id,
        destination: trip.destination,
        tripType: trip.tripType,
        budget: trip.budget,
        totalDays,
      },

      recommendations,

      retrieval: {
        strategy:
          retrievalResult.strategy,

        providersUsed:
          retrievalResult.providersUsed,

        fallbackUsed:
          retrievalResult.fallbackUsed,

        cacheHit:
          retrievalResult.cache?.hit ??
          false,
      },
    });
  } catch (error) {
    console.error(
      "Recommendation Error:",
      error
    );

    return res.status(500).json({
      success: false,
      message:
        "Failed to fetch recommendations.",
    });
  }
};

export const getTripItinerary = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = getUserId(req);

    const trip = await Trip.findById(id);

    if (!trip) {
      return res.status(404).json({
        success: false,
        message: "Trip not found.",
      });
    }

    const hasAccess = await userCanAccessTrip(trip, userId);

    if (!hasAccess) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to access this trip.",
      });
    }

    const days = await Itinerary.find({
      tripId: id,
    }).sort({ dayNumber: 1 });

    if (!days.length) {
      return res.status(404).json({
        success: false,
        message: "No itinerary found. Create an AI trip first.",
      });
    }

    const fullItinerary = await Promise.all(
      days.map(async (day) => {
        const activities = await Activity.find({
          itineraryId: day._id,
        }).sort({ createdAt: 1 });

        return {
          ...day.toObject(),
          activities,
        };
      })
    );

    return res.status(200).json({
      success: true,
      days: fullItinerary,
    });

  } catch (error) {
    console.error(error);

    return res.status(500).json({
      success: false,
      message: "Failed to fetch itinerary.",
    });
  }
};

export const replanTripDay = async (req, res) => {
  try {
    const { id } = req.params;

    const {
      instruction,
      targetDay,
      lockedActivityIds = [],
    } = req.body;

    const userId = getUserId(req);

    // --------------------------------------------------
    // 1. Validate request
    // --------------------------------------------------

    if (
      !instruction ||
      typeof instruction !== "string" ||
      !instruction.trim()
    ) {
      return res.status(400).json({
        success: false,
        message:
          "A replanning instruction is required.",
      });
    }

    const parsedTargetDay = Number(targetDay);

    if (
      !Number.isInteger(parsedTargetDay) ||
      parsedTargetDay < 1
    ) {
      return res.status(400).json({
        success: false,
        message:
          "targetDay must be a positive integer.",
      });
    }

    if (!Array.isArray(lockedActivityIds)) {
      return res.status(400).json({
        success: false,
        message:
          "lockedActivityIds must be an array.",
      });
    }

    // --------------------------------------------------
    // 2. Trip + authorization
    // --------------------------------------------------

    const trip = await Trip.findById(id);

    if (!trip) {
      return res.status(404).json({
        success: false,
        message: "Trip not found.",
      });
    }

    const hasAccess =
      await userCanAccessTrip(
        trip,
        userId
      );

    if (!hasAccess) {
      return res.status(403).json({
        success: false,
        message:
          "You are not authorized to replan this trip.",
      });
    }

    // --------------------------------------------------
    // 3. Validate day range
    // --------------------------------------------------

    const startDate = new Date(
      trip.startDate
    );

    const endDate = new Date(
      trip.endDate
    );

    const totalDays =
      Math.ceil(
        (endDate - startDate) /
          (1000 * 60 * 60 * 24)
      ) + 1;

    if (parsedTargetDay > totalDays) {
      return res.status(400).json({
        success: false,
        message: `targetDay must be between 1 and ${totalDays}.`,
      });
    }

    // --------------------------------------------------
    // 4. Load target itinerary day
    // --------------------------------------------------

    const targetItinerary =
      await Itinerary.findOne({
        tripId: trip._id,
        dayNumber: parsedTargetDay,
      });

    if (!targetItinerary) {
      return res.status(404).json({
        success: false,
        message:
          "Target itinerary day not found.",
      });
    }

    const existingActivities =
      await Activity.find({
        itineraryId:
          targetItinerary._id,
      }).sort({
        createdAt: 1,
      });

    // --------------------------------------------------
    // 5. Validate locked activities
    // --------------------------------------------------

    const lockedIdSet = new Set(
      lockedActivityIds.map(String)
    );

    const lockedActivities =
      existingActivities.filter(
        (activity) =>
          lockedIdSet.has(
            activity._id.toString()
          )
      );

    if (
      lockedActivities.length !==
      lockedIdSet.size
    ) {
      return res.status(400).json({
        success: false,
        message:
          "One or more locked activities do not belong to the target day.",
      });
    }

    // Do not lock meals in optimizer
    const optimizerLockedActivities =
      lockedActivities.filter(
        (activity) =>
          !isMealActivity(activity)
      );

    // --------------------------------------------------
    // 6. Parse natural-language instruction
    // --------------------------------------------------

    const currentNonMealActivities =
      existingActivities.filter(
        (activity) =>
          !isMealActivity(activity)
      );


    const currentDayCost =
      getActivityCostTotal(
        currentNonMealActivities
      );

    if (
      currentNonMealActivities.length > 0 &&
      optimizerLockedActivities.length === currentNonMealActivities.length
    ) {
      return res.status(200).json({
        success: true,
        message: `Day ${parsedTargetDay} is unchanged — every activity was locked.`,
        instruction,
        noOp: true,
        explanation: {
          summary: "All activities on this day were locked, so nothing was replanned.",
          beforeCost: currentDayCost,
          afterCost: currentDayCost,
          estimatedSavings: 0,
          beforeActivityCount: currentNonMealActivities.length,
          afterActivityCount: currentNonMealActivities.length,
          lockedActivitiesPreserved: optimizerLockedActivities.length,
        },
        day: {
          ...targetItinerary.toObject(),
          activities: existingActivities,
        },
      });
    }

    const constraints =
      await extractAIReplanIntent({
        instruction,

        targetDay:
          parsedTargetDay,

        tripContext: {
          destination:
            trip.destination,

          tripType:
            trip.tripType,

          travelStyle:
            trip.travelStyle,

          budget:
            Number(trip.budget || 0),

          totalDays,

          currentDayCost,

          currentActivityCount:
            currentNonMealActivities.length,
        },
      });

    // --------------------------------------------------
    // 7. Resolve destination
    // --------------------------------------------------

    const resolved =
      await resolveDestination(
        trip.destination
      );

    if (!resolved) {
      return res.status(400).json({
        success: false,
        message:
          "Could not resolve destination.",
      });
    }

    const cityLat =
      resolved.latitude;

    const cityLon =
      resolved.longitude;

    // --------------------------------------------------
    // 8. Retrieve fresh candidate places
    // --------------------------------------------------

    const searchRadius =
      getSearchRadius(totalDays);

    const retrievalResult =
  await fetchHybridCandidatePlaces({
    latitude: cityLat,
    longitude: cityLon,
    tripType: trip.tripType,
    radius: searchRadius,
  });



    if (
      !retrievalResult.success ||
      !Array.isArray(
        retrievalResult.places
      ) ||
      retrievalResult.places.length === 0
    ) {
      return res.status(400).json({
        success: false,
        message:
          "No valid candidate places are available for replanning.",
      });
    }


    const places =
      retrievalResult.places;


    console.log(
      "Replan retrieval:",
      {
        strategy:
          retrievalResult.strategy,

        providersUsed:
          retrievalResult.providersUsed,

        cacheHit:
          retrievalResult.cache?.hit ??
          false,

        placeCount:
          places.length,
      }
    );

    const uniquePlaces =
      deduplicatePlaces(places);

    const filteredPlaces =
      filterPlaces(
        uniquePlaces,
        trip.tripType
      );

    const placesForRanking =
      filteredPlaces.length >= 15
        ? filteredPlaces
        : uniquePlaces;

    const rankedPlaces =
      rankPlaces(
        placesForRanking,
        trip.tripType,
        trip.budget
      );

    // --------------------------------------------------
    // 9. Exclude places already used on OTHER days
    // --------------------------------------------------

    const otherDays =
      await Itinerary.find({
        tripId: trip._id,
        _id: {
          $ne: targetItinerary._id,
        },
      });

    const otherDayActivities =
      await Activity.find({
        itineraryId: {
          $in: otherDays.map(
            (day) => day._id
          ),
        },
        category: {
          $ne: "meal",
        },
      });

    const usedPlaceNames =
      new Set(
        otherDayActivities.map(
          (activity) =>
            activity.title
              .toLowerCase()
              .trim()
        )
      );

    const lockedNames =
      new Set(
        optimizerLockedActivities.map(
          (activity) =>
            activity.title
              .toLowerCase()
              .trim()
        )
      );

    const candidatePool =
      rankedPlaces
        .filter((place) => {
          if (!place.name) {
            return false;
          }

          if (
            typeof place.latitude !==
              "number" ||
            typeof place.longitude !==
              "number"
          ) {
            return false;
          }

          const normalizedName =
            place.name
              .toLowerCase()
              .trim();

          if (
            usedPlaceNames.has(
              normalizedName
            )
          ) {
            return false;
          }

          if (
            lockedNames.has(
              normalizedName
            )
          ) {
            return false;
          }

          return true;
        })
        .slice(0, 60)
        .map(
          sanitizeOptimizerAttraction
        );

    if (!candidatePool.length) {
      return res.status(400).json({
        success: false,
        message:
          "No valid candidate places are available for replanning.",
      });
    }

    // --------------------------------------------------
    // 10. Calculate a single-day budget
    // --------------------------------------------------

    const dailyBudget =
      Number(trip.budget || 0) /
      Math.max(totalDays, 1);

    // --------------------------------------------------
    // 11. Python optimizer payload
    // --------------------------------------------------

    const pythonPayload = {
      preferences: {
        max_budget: dailyBudget,
        interests: [
          trip.tripType,
        ],
      },

      attractions:
        candidatePool,

      start_latitude:
        cityLat,

      start_longitude:
        cityLon,

      total_days: 1,

      daily_time_limit:
        getDailyTimeLimit(
          trip.travelStyle
        ),

      constraints: {
        target_day: 1,

        budget_multiplier:
          constraints.budgetMultiplier,

        minimize_travel:
          constraints.minimizeTravel,

        max_activities:
          constraints.maxActivities,

        pace:
          constraints.pace,

        preferred_categories:
          constraints.preferredCategories,

        excluded_categories:
          constraints.excludedCategories,

        locked_activities:
          optimizerLockedActivities.map(
            buildLockedActivityPayload
          ),
      },
    };

    // --------------------------------------------------
    // 12. Call optimizer
    // --------------------------------------------------

    const engineUrl =
      process.env.OPTIMIZER_URL ||
      "http://localhost:8000/generate-plan";

    let optimizedPlan;

    try {
      const pythonResponse =
        await axios.post(
          engineUrl,
          pythonPayload,
          {
            timeout: 25000,
          }
        );

      optimizedPlan =
        pythonResponse.data;
    } catch (engineError) {
      console.error(
        "Replan optimizer error:",
        engineError.response?.data ||
          engineError.message
      );

      return res.status(503).json({
        success: false,
        message:
          "AI replanning engine is temporarily unavailable. Existing itinerary was not changed.",
      });
    }

    // --------------------------------------------------
    // 13. Validate optimizer response BEFORE deletion
    // --------------------------------------------------

    const optimizedDay =
      optimizedPlan?.days?.[0];

    if (
      !optimizedDay ||
      !Array.isArray(
        optimizedDay.route
      )
    ) {
      return res.status(502).json({
        success: false,
        message:
          "AI optimizer returned an invalid plan. Existing itinerary was not changed.",
      });
    }

    if (
      optimizedDay.route.length === 0
    ) {
      return res.status(422).json({
        success: false,
        message:
          "AI optimizer could not produce a feasible replacement day. Existing itinerary was not changed.",
      });
    }

    // Validate every route entry has usable data before we touch the DB.
    const invalidRoutePlace = optimizedDay.route.find(
      (place) =>
        !place ||
        typeof place.name !== "string" ||
        !place.name.trim() ||
        !Number.isFinite(Number(place.latitude)) ||
        !Number.isFinite(Number(place.longitude))
    );

    if (invalidRoutePlace) {
      return res.status(502).json({
        success: false,
        message:
          "AI optimizer returned malformed attraction data. Existing itinerary was not changed.",
      });
    }

    // --------------------------------------------------
    // 14. Build explanation BEFORE persistence
    // --------------------------------------------------

    const explanation =
      createReplanExplanation({
        constraints,
        beforeActivities:
          existingActivities,
        afterRoute:
          optimizedDay.route,
        lockedCount:
          optimizerLockedActivities.length,
      });

    // --------------------------------------------------
    // 15. Build time slots
    // --------------------------------------------------

    const timeSlots =
      applyTimeSlots(
        optimizedDay.route,
        cityLat,
        cityLon
      );

    // --------------------------------------------------
    // 16. Build replacement documents in memory
    // --------------------------------------------------

    const replacementDocuments = [];

    for (const slot of timeSlots) {
      if (slot.isMeal) {
        const mealDuration =
          slot.label === "Tea" ? 30 : 60;

        const mealStartMinutes =
          timeToMinutes(slot.time);

        if (mealStartMinutes === null) {
          return res.status(502).json({
            success: false,
            message: `AI optimizer returned an invalid time for ${slot.label}. Existing itinerary was not changed.`,
          });
        }

        const mealEndMinutes =
          mealStartMinutes + mealDuration;

        replacementDocuments.push({
          itineraryId: targetItinerary._id,

          title: slot.label,

          category: "meal",

          location: "TBD",

          description: `Scheduled ${slot.label.toLowerCase()} break.`,

          startTime: minutesToTime(mealStartMinutes),

          endTime: minutesToTime(mealEndMinutes),

          estimatedDuration: mealDuration,

          estimatedCost:
            slot.label === "Breakfast" || slot.label === "Tea"
              ? 100
              : 300,

          source: "User",
        });

        continue;
      }

      const place = slot.place;

      const specificCategory = getMostSpecificCategory(
        place.categories || [place.category].filter(Boolean)
      );

      const friendlyCategory = specificCategory
        ? specificCategory.split(".").pop().replaceAll("_", " ")
        : place.category || "attraction";

      const latitude = Number(place.latitude);
      const longitude = Number(place.longitude);

      const duration = Math.max(
        15,
        Math.min(Number(place.estimated_duration) || 60, 480)
      );

      const startMinutes = timeToMinutes(slot.time);

      if (startMinutes === null) {
        return res.status(502).json({
          success: false,
          message: `AI optimizer returned an invalid time for ${place.name}. Existing itinerary was not changed.`,
        });
      }

      const endMinutes = startMinutes + duration;

      replacementDocuments.push({
        itineraryId: targetItinerary._id,

        title: place.name,

        category: friendlyCategory,

        location:
          place.formatted ??
          (Number.isFinite(latitude) && Number.isFinite(longitude)
            ? `${latitude.toFixed(4)}, ${longitude.toFixed(4)}`
            : "Location unavailable"),

        coordinates: {
          latitude: Number.isFinite(latitude) ? latitude : undefined,
          longitude: Number.isFinite(longitude) ? longitude : undefined,
        },

        startTime: minutesToTime(startMinutes),

        endTime: minutesToTime(endMinutes),

        description: place.locked
          ? `Preserved locked activity at ${slot.time}.`
          : `AI-replanned activity scheduled at ${slot.time}.`,

        estimatedCost: Number(place.average_cost || 0),

        estimatedDuration: duration,

        rating: Number(place.rating || 0),

        source: "Geoapify",
      });
    }

    // --------------------------------------------------
    // 17. Persist atomically
    // --------------------------------------------------

    const session = await mongoose.startSession();
    let newActivities = [];

    try {
      await session.withTransaction(async () => {
        await Activity.deleteMany(
          { itineraryId: targetItinerary._id },
          { session }
        );

        newActivities = await Activity.insertMany(
          replacementDocuments,
          { session }
        );
      });
    } catch (transactionError) {
      console.error("Replan transaction failed:", transactionError);

      return res.status(500).json({
        success: false,
        message:
          "Failed to persist the replanned day. Existing itinerary was not changed.",
      });
    } finally {
      await session.endSession();
    }

    // --------------------------------------------------
    // 18. Response
    // --------------------------------------------------

    return res.status(200).json({
      success: true,

      message:
        `Day ${parsedTargetDay} replanned successfully.`,

      instruction,

      interpretedConstraints: {
        targetDay:
          parsedTargetDay,

        budgetMultiplier:
          constraints.budgetMultiplier,

        minimizeTravel:
          constraints.minimizeTravel,

        maxActivities:
          constraints.maxActivities,

        pace:
          constraints.pace,

        preferredCategories:
          constraints.preferredCategories,

        excludedCategories:
          constraints.excludedCategories,

        extractionMode:
          constraints.extractionMode,

        intentSummary:
          constraints.intentSummary,
      },

      explanation,

      optimizerSummary:
        optimizedPlan.tripSummary ||
        null,

      day: {
        ...targetItinerary.toObject(),
        activities:
          newActivities,
      },
    });

  } catch (error) {
    console.error(
      "AI Replan Error:",
      error
    );

    return res.status(500).json({
      success: false,
      message:
        error.message ||
        "Failed to replan itinerary day.",
    });
  }
};

// UPDATED per latest request:
// 1. Empty/missing itinerary day no longer 404s — discovery must work
//    before an itinerary schedule exists.
// 2. targetDay is clamped to a safe value (1) instead of rejecting the
//    request outright, since a stale/out-of-range day sent by the
//    frontend shouldn't block a general/city-wide discovery query like
//    "Show hotels in Pune".
export const handleCopilotMessage = async (
  req,
  res
) => {
  try {
    const { id } =
      req.params;

    const {
      message,
      targetDay,
    } = req.body;


    const userId =
      getUserId(req);


    if (
      !message ||
      typeof message !== "string" ||
      !message.trim()
    ) {
      return res.status(400).json({
        success: false,
        message:
          "Copilot message is required.",
      });
    }


    const parsedTargetDay =
      Number(targetDay);


    if (
      !Number.isInteger(
        parsedTargetDay
      ) ||
      parsedTargetDay < 1
    ) {
      return res.status(400).json({
        success: false,
        message:
          "targetDay must be a positive integer.",
      });
    }


    const trip =
      await Trip.findById(id);


    if (!trip) {
      return res.status(404).json({
        success: false,
        message:
          "Trip not found.",
      });
    }


    const hasAccess =
      await userCanAccessTrip(
        trip,
        userId
      );


    if (!hasAccess) {
      return res.status(403).json({
        success: false,
        message:
          "You are not authorized to access this trip.",
      });
    }


    const startDate =
      new Date(
        trip.startDate
      );

    const endDate =
      new Date(
        trip.endDate
      );


    const totalDays =
      Math.ceil(
        (
          endDate -
          startDate
        ) /
        (
          1000 *
          60 *
          60 *
          24
        )
      ) + 1;


    // Clamp instead of rejecting: a stale/out-of-range day picked on the
    // client shouldn't block a general discovery query.
    const safeTargetDay =
      parsedTargetDay > totalDays
        ? 1
        : parsedTargetDay;


    let targetItinerary =
      await Itinerary.findOne({
        tripId: trip._id,
        dayNumber: safeTargetDay,
      });


    // --------------------------------------
    // Empty/missing day support
    // --------------------------------------
    // Copilot discovery must work even when
    // no itinerary schedule exists yet.
    const existingActivities =
      targetItinerary
        ? await Activity.find({
            itineraryId:
              targetItinerary._id,
          }).sort({
            startTime: 1,
            createdAt: 1,
          })
        : [];

    const nonMealActivities =
      existingActivities.filter(
        (activity) =>
          !isMealActivity(
            activity
          )
      );


    const currentDayCost =
      getActivityCostTotal(
        nonMealActivities
      );


    const intent =
      await extractAICopilotIntent({
        instruction:
          message,

        targetDay:
          safeTargetDay,

        tripContext: {
          destination:
            trip.destination,

          tripType:
            trip.tripType,

          travelStyle:
            trip.travelStyle,

          budget:
            Number(
              trip.budget || 0
            ),

          totalDays,

          currentDayCost,

          currentActivityCount:
            nonMealActivities.length,
        },
      });


    // Pure replanning request — no discovery component at all.
    if (
      intent.intent ===
      "REPLAN_DAY"
    ) {
      return res.status(200).json({
        success: true,

        intent:
          "REPLAN_DAY",

        action:
          "REPLAN_REQUIRED",

        interpretedIntent:
          intent,

        message:
          "This request should be processed by the adaptive replanning workflow.",
      });
    }

    // From here on we're doing discovery — either the whole message was
    // a discovery request (DISCOVER_NEARBY), or it was a COMBINED
    // request and we run the discovery half now while flagging the
    // replan half for the client to forward separately.
   const isCombined =
  intent.intent === "COMBINED";


// Support both AI response shapes:
//
// 1. Flat COMBINED:
// {
//   intent: "COMBINED",
//   placeType: "restaurant",
//   anchorMode: "last_activity",
//   radiusKm: 3
// }
//
// 2. Nested COMBINED:
// {
//   intent: "COMBINED",
//   discovery: {
//     placeType: "restaurant",
//     anchorMode: "last_activity",
//     radiusKm: 3
//   }
// }
const discoveryIntent =
  isCombined
    ? (
        intent.discovery &&
        typeof intent.discovery === "object"
          ? {
              ...intent,
              ...intent.discovery,
            }
          : intent
      )
    : intent;


// Validate actual discovery fields,
// not merely object existence.
if (
  !discoveryIntent ||
  typeof discoveryIntent.placeType !== "string" ||
  !discoveryIntent.placeType.trim()
) {
  return res.status(422).json({
    success: false,
    message:
      "Copilot understood the combined request but could not determine the nearby place type.",
    interpretedIntent:
      intent,
  });
}
const safeRadiusKm =
  Number.isFinite(
    Number(discoveryIntent.radiusKm)
  )
    ? Math.max(
        0.5,
        Math.min(
          Number(discoveryIntent.radiusKm),
          20
        )
      )
    : 3;
    /*
     * Resolve discovery anchor.
     */
    let anchorLatitude =
      null;

    let anchorLongitude =
      null;

    let anchorActivity =
      null;


    if (
      discoveryIntent.anchorMode ===
        "last_activity" ||
      discoveryIntent.anchorMode ===
        "day_route"
    ) {
      const activitiesWithCoordinates =
        nonMealActivities.filter(
          (activity) =>
            Number.isFinite(
              Number(
                activity
                  .coordinates
                  ?.latitude
              )
            ) &&
            Number.isFinite(
              Number(
                activity
                  .coordinates
                  ?.longitude
              )
            )
        );


      if (
        activitiesWithCoordinates
          .length > 0
      ) {
        anchorActivity =
          activitiesWithCoordinates[
            activitiesWithCoordinates
              .length - 1
          ];


        anchorLatitude =
          Number(
            anchorActivity
              .coordinates
              .latitude
          );


        anchorLongitude =
          Number(
            anchorActivity
              .coordinates
              .longitude
          );
      }
    }


    /*
     * Fallback to destination center. This is also what fires when
     * there is no itinerary day at all yet (targetItinerary is null),
     * since nonMealActivities will be empty in that case too.
     */
    if (
      !Number.isFinite(
        anchorLatitude
      ) ||
      !Number.isFinite(
        anchorLongitude
      )
    ) {
      const resolved =
        await resolveDestination(
          trip.destination
        );


      if (!resolved) {
        return res.status(400).json({
          success: false,
          message:
            "Could not resolve discovery location.",
        });
      }


      anchorLatitude =
        Number(
          resolved.latitude
        );

      anchorLongitude =
        Number(
          resolved.longitude
        );
    }


    const nearbyPlaces =
      await fetchNearbyPlaces({
        latitude:
          anchorLatitude,

        longitude:
          anchorLongitude,

        placeType:
          discoveryIntent.placeType,

        radius:
  Math.round(
    safeRadiusKm * 1000
  ),

        limit: 12,
      });


    /*
     * Exclude places already present
     * in this day.
     */
    const existingNames =
      new Set(
        existingActivities.map(
          (activity) =>
            activity.title
              .toLowerCase()
              .trim()
        )
      );


    const suggestions =
      nearbyPlaces
        .filter(
          (place) =>
            !existingNames.has(
              place.name
                .toLowerCase()
                .trim()
            )
        )
        .slice(0, 8)
        .map(
          (place) => ({
            placeId:
              place.place_id,

            name:
              place.name,

            formatted:
              place.formatted,

            latitude:
              place.latitude,

            longitude:
              place.longitude,

            categories:
              place.categories,

            distanceKm:
              place.distanceKm,

            placeType:
              discoveryIntent.placeType,

            website:
              place.website,

            phone:
              place.phone,

            estimatedCost:
              estimateDiscoveryCost(
                discoveryIntent.placeType
              ),

            estimatedDuration:
              estimateDiscoveryDuration(
                discoveryIntent.placeType
              ),
          })
        );


    return res.status(200).json({
      success: true,

      intent:
        isCombined ? "COMBINED" : "DISCOVER_NEARBY",

      interpretedIntent:
        intent,

      targetDay:
        safeTargetDay,

      anchor: {
        mode:
          discoveryIntent.anchorMode,

        activityId:
          anchorActivity
            ?._id ||
          null,

        activityName:
          anchorActivity
            ?.title ||
          null,

        latitude:
          anchorLatitude,

        longitude:
          anchorLongitude,
      },

      suggestions,

      ...(isCombined
        ? {
            replan: {
              action: "REPLAN_REQUIRED",
              instruction:
                intent.replan?.instruction || message,
              message:
                "Discovery suggestions are included above. The budget/pace changes in this message should also be sent to the replanning workflow.",
            },
          }
        : {}),
    });

  } catch (error) {
    console.error(
      "Copilot Message Error:",
      error
    );


    return res.status(500).json({
      success: false,
      message:
        error.message ||
        "Failed to process Copilot request.",
    });
  }
};

// UPDATED: creates the itinerary day on demand instead of 404ing, so
// suggestions surfaced by the empty-day-safe handleCopilotMessage() can
// actually be added.
export const addCopilotSuggestion = async (
  req,
  res
) => {
  try {
    const { id } = req.params;

    const {
      targetDay,
      suggestion,
    } = req.body;

    const userId =
      getUserId(req);


    // -----------------------------
    // 1. Validate request
    // -----------------------------
    const parsedTargetDay =
      Number(targetDay);

    if (
      !Number.isInteger(parsedTargetDay) ||
      parsedTargetDay < 1
    ) {
      return res.status(400).json({
        success: false,
        message:
          "targetDay must be a positive integer.",
      });
    }


    if (
      !suggestion ||
      typeof suggestion !== "object"
    ) {
      return res.status(400).json({
        success: false,
        message:
          "A valid suggestion is required.",
      });
    }


    const latitude =
      Number(suggestion.latitude);

    const longitude =
      Number(suggestion.longitude);


    if (
      !suggestion.name ||
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude)
    ) {
      return res.status(400).json({
        success: false,
        message:
          "Suggestion must include name and valid coordinates.",
      });
    }


    // -----------------------------
    // 2. Load trip + authorize
    // -----------------------------
    const trip =
      await Trip.findById(id);

    if (!trip) {
      return res.status(404).json({
        success: false,
        message:
          "Trip not found.",
      });
    }


    const hasAccess =
      await userCanAccessTrip(
        trip,
        userId
      );

    if (!hasAccess) {
      return res.status(403).json({
        success: false,
        message:
          "You are not authorized to modify this trip.",
      });
    }


    // -----------------------------
    // 3. Find (or create) target itinerary day
    // -----------------------------
    let itinerary =
      await Itinerary.findOne({
        tripId: trip._id,
        dayNumber: parsedTargetDay,
      });


    // Create empty itinerary day on demand
    if (!itinerary) {
      const dayDate =
        new Date(trip.startDate);

      dayDate.setDate(
        dayDate.getDate() +
        (parsedTargetDay - 1)
      );

      itinerary =
        await Itinerary.create({
          tripId:
            trip._id,

          dayNumber:
            parsedTargetDay,

          date:
            dayDate,
        });
    }


    // -----------------------------
    // 4. Prevent duplicates (fast path — actual guarantee is the unique
    //    index in Activity.js + the 11000 catch around create() below)
    // -----------------------------
    const normalizedTitle =
      normalizeTitle(suggestion.name);

    const duplicate =
      await Activity.findOne({
        itineraryId: itinerary._id,
        normalizedTitle,
      });


    if (duplicate) {
      return res.status(409).json({
        success: false,
        message:
          "This place already exists in the selected day.",
      });
    }


    // -----------------------------
    // 5. Load current timeline
    // -----------------------------
    const activities =
      await Activity.find({
        itineraryId: itinerary._id,
      });


    const scheduledActivities =
      activities
        .filter(
          (activity) =>
            timeToMinutes(
              activity.endTime
            ) !== null
        )
        .sort(
          (a, b) =>
            timeToMinutes(a.endTime) -
            timeToMinutes(b.endTime)
        );


    const lastActivity =
      scheduledActivities.length > 0
        ? scheduledActivities[
            scheduledActivities.length - 1
          ]
        : null;


    // -----------------------------
    // 6. Calculate insertion time
    // -----------------------------
    let travelMinutes = 0;

    let distanceKm = null;

    let startMinutes;


    if (lastActivity) {
      startMinutes =
        timeToMinutes(
          lastActivity.endTime
        );


      const lastLat =
        Number(
          lastActivity.coordinates
            ?.latitude
        );

      const lastLon =
        Number(
          lastActivity.coordinates
            ?.longitude
        );


      if (
        Number.isFinite(lastLat) &&
        Number.isFinite(lastLon)
      ) {
        distanceKm =
          calculateDistanceKm(
            lastLat,
            lastLon,
            latitude,
            longitude
          );


        travelMinutes =
          estimateTravelMinutes(
            distanceKm
          );


        startMinutes +=
          travelMinutes;
      }

    } else {
      // Empty day fallback
      startMinutes =
        9 * 60;
    }


    // Reject rather than wrap: startMinutes past midnight is invalid.
    if (startMinutes >= DAY_END_MINUTES) {
      return res.status(422).json({
        success: false,
        message:
          "There is no time left in this day to fit another activity. Try a different day or remove an existing activity first.",
      });
    }


    // -----------------------------
    // 7. Calculate duration/end time
    // -----------------------------
    const rawDuration =
      Number(
        suggestion.estimatedDuration
      );


    const duration =
      Number.isFinite(rawDuration)
        ? Math.max(
            15,
            Math.min(
              rawDuration,
              240
            )
          )
        : 60;


    const endMinutes =
      startMinutes + duration;

    // Reject instead of clipping to 1440: minutesToTime(1440) wraps to
    // "00:00", which would put the end time before the start time on
    // the same day and leave estimatedDuration inconsistent with the
    // actual scheduled window.
    if (endMinutes >= DAY_END_MINUTES) {
      return res.status(422).json({
        success: false,
        message:
          "This activity would run past midnight. Try a different day, an earlier start, or remove an existing activity to free up time.",
      });
    }


    // -----------------------------
    // 8. Persist activity
    // -----------------------------
    let newActivity;

    try {
      newActivity =
        await Activity.create({
          itineraryId:
            itinerary._id,

          title:
            suggestion.name.trim(),

          normalizedTitle,

          description:
            `Added from TripMitra AI nearby discovery.`,

          location:
            suggestion.formatted || "",

          coordinates: {
            latitude,
            longitude,
          },

          category:
            suggestion.placeType ||
            "food",

          startTime:
            minutesToTime(
              startMinutes
            ),

          endTime:
            minutesToTime(
              endMinutes
            ),

          estimatedCost:
            Math.max(
              0,
              Number(
                suggestion.estimatedCost
              ) || 0
            ),

          estimatedDuration:
            duration,

          rating:
            Math.max(
              0,
              Math.min(
                5,
                Number(
                  suggestion.rating
                ) || 0
              )
            ),

          source:
            "Geoapify",

          notes:
            distanceKm !== null
              ? `Approximately ${distanceKm.toFixed(
                  2
                )} km from the previous stop; estimated travel ${travelMinutes} min.`
              : "Added through TripMitra AI Copilot.",
        });
    } catch (createError) {
      if (createError?.code === 11000) {
        return res.status(409).json({
          success: false,
          message:
            "This place already exists in the selected day.",
        });
      }
      throw createError;
    }


    // -----------------------------
    // 9. Return insertion metadata
    // -----------------------------
    return res.status(201).json({
      success: true,

      message:
        `${newActivity.title} added to Day ${parsedTargetDay}.`,

      activity:
        newActivity,

      insertion: {
        mode:
          "append_after_last_activity",

        previousActivityId:
          lastActivity?._id ||
          null,

        previousActivityTitle:
          lastActivity?.title ||
          null,

        distanceKm:
          distanceKm !== null
            ? Number(
                distanceKm.toFixed(2)
              )
            : null,

        estimatedTravelMinutes:
          travelMinutes,

        startTime:
          newActivity.startTime,

        endTime:
          newActivity.endTime,
      },
    });

  } catch (error) {
    console.error(
      "Add Copilot Suggestion Error:",
      error
    );

    return res.status(500).json({
      success: false,
      message:
        error.message ||
        "Failed to add suggestion to itinerary.",
    });
  }
};