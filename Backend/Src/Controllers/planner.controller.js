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
import {
  extractAIReplanIntent,
  extractAICopilotIntent,
} from "../Services/aiReplanIntent.service.js";

import {
  fetchCandidatePlaces,
  fetchNearbyPlaces,
} from "../Services/retrieval.service.js";
import {
  getTripFinanceSummary,
} from "../Services/finance.service.js";
import {
  fetchHybridCandidatePlaces,
} from "../Services/placeRetrievalOrchestrator.service.js";


const getUserId = (req) => req.user?._id || req.user?.id || null;
const hasValidCoordinates = (location) => {
  const latitude = location?.latitude;
  const longitude = location?.longitude;

  if (
    latitude === null ||
    latitude === undefined ||
    latitude === "" ||
    longitude === null ||
    longitude === undefined ||
    longitude === ""
  ) {
    return false;
  }

  const lat = Number(latitude);
  const lon = Number(longitude);

  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180 &&
    !(lat === 0 && lon === 0)
  );
};
const hasValidLatLon = (
  latitude,
  longitude
) => {
  if (
    latitude === null ||
    latitude === undefined ||
    latitude === "" ||
    longitude === null ||
    longitude === undefined ||
    longitude === ""
  ) {
    return false;
  }

  const lat =
    Number(latitude);

  const lon =
    Number(longitude);

  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180 &&
    !(lat === 0 && lon === 0)
  );
};


const resolveAndPersistTripLocations = async (trip) => {
  let originLocation = hasValidCoordinates(trip.originLocation)
    ? trip.originLocation
    : null;

  let destinationLocation = hasValidCoordinates(trip.destinationLocation)
    ? trip.destinationLocation
    : null;

  let changed = false;

  if (!originLocation) {
    const resolvedOrigin = await resolveDestination(trip.origin);

    if (!resolvedOrigin) {
      const error = new Error("Could not resolve trip starting location.");
      error.statusCode = 400;
      throw error;
    }

    trip.originLocation = {
      formattedAddress:
        resolvedOrigin.formatted ||
        resolvedOrigin.formattedAddress ||
        trip.origin,
      latitude: Number(resolvedOrigin.latitude),
      longitude: Number(resolvedOrigin.longitude),
      provider: resolvedOrigin.provider || "Nominatim",
      resolvedAt: new Date(),
    };

    originLocation = trip.originLocation;
    changed = true;
  }

  if (!destinationLocation) {
    const resolvedDestination = await resolveDestination(trip.destination);

    if (!resolvedDestination) {
      const error = new Error("Could not resolve trip destination.");
      error.statusCode = 400;
      throw error;
    }

    trip.destinationLocation = {
      formattedAddress:
        resolvedDestination.formatted ||
        resolvedDestination.formattedAddress ||
        trip.destination,
      latitude: Number(resolvedDestination.latitude),
      longitude: Number(resolvedDestination.longitude),
      provider: resolvedDestination.provider || "Nominatim",
      resolvedAt: new Date(),
    };

    destinationLocation = trip.destinationLocation;
    changed = true;
  }

  if (changed) {
    await trip.save();
  }

  return {
    origin: {
      latitude: Number(originLocation.latitude),
      longitude: Number(originLocation.longitude),
      formattedAddress:
        originLocation.formattedAddress || trip.origin,
    },
    destination: {
      latitude: Number(destinationLocation.latitude),
      longitude: Number(destinationLocation.longitude),
      formattedAddress:
        destinationLocation.formattedAddress || trip.destination,
    },
  };
};

const normalizeOptimizerTime = (value) => {
  if (typeof value !== "string") return null;

  const match = value.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;

  const hours = Number(match[1]);
  const minutes = Number(match[2]);

  if (
    !Number.isInteger(hours) ||
    !Number.isInteger(minutes) ||
    hours < 0 ||
    hours > 23 ||
    minutes < 0 ||
    minutes > 59
  ) {
    return null;
  }

  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
};

const getRouteStartTime = (place) =>
  normalizeOptimizerTime(
    place.startTime ??
    place.start_time ??
    place.visitStartTime ??
    place.visit_start_time ??
    place.arrivalTime ??
    place.arrival_time
  );

const getRouteEndTime = (place, startTime, duration) => {
  const direct =
    normalizeOptimizerTime(
      place.endTime ??
      place.end_time ??
      place.departureTime ??
      place.departure_time
    );

  if (direct) return direct;

  const startMinutes = timeToMinutes(startTime);
  if (startMinutes === null) return null;

  return minutesToTime(startMinutes + duration);
};

const buildOptimizationMetadata = (generatedPlan) => {
  const optimization =
    generatedPlan?.optimization || {};

  const matrix =
    optimization?.matrix || {};

  const summary =
    generatedPlan?.tripSummary || {};

  const algorithms =
    Array.isArray(optimization.algorithms)
      ? optimization.algorithms
          .map((item) => item?.name)
          .filter(Boolean)
      : [];

  return {
    algorithm:
      algorithms.length > 0
        ? algorithms.join(" + ")
        : null,

    matrixSource:
      matrix.provider || null,

    cacheHitEdges: 0,

    requiredEdges: 0,

    baselineObjective:
      Number.isFinite(
        Number(
          summary.initialRouteDistanceKm
        )
      )
        ? Number(
            summary.initialRouteDistanceKm
          )
        : null,

    optimizedObjective:
      Number.isFinite(
        Number(
          summary.optimizedRouteDistanceKm
        )
      )
        ? Number(
            summary.optimizedRouteDistanceKm
          )
        : null,

    improvementPercent:
      Number(
        summary.improvementPercent || 0
      ),

    totalDistanceKm:
      Number(
        summary.totalDistanceKm || 0
      ),

    totalTravelMinutes:
      Number(
        summary.totalTravelMinutes || 0
      ),

    budgetViolation: 0,

    overloadMinutes: 0,

    timeWindowViolationMinutes: 0,

    backtrackingPenalty: 0,

    uncoveredCount:
      Number(
        summary.unscheduledPlaces || 0
      ),

    optimizedAt:
      new Date(),
  };
};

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
// insertion past the optimizer's operating window (day_end_time: "20:00").
const DAY_END_MINUTES = 20 * 60; // 1200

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



const buildLockedActivityPayload = (
  activity,
  position
) => ({
  activity_id:
    activity._id.toString(),

  name:
    activity.title,

  latitude:
    activity.coordinates?.latitude ??
    null,

  longitude:
    activity.coordinates?.longitude ??
    null,

  average_cost:
    Number(
      activity.estimatedCost || 0
    ),

  estimated_duration:
    Number(
      activity.estimatedDuration || 60
    ),

  category:
    activity.category || null,

  categories:
    activity.category
      ? [activity.category]
      : [],

  formatted:
    activity.location || null,

  position:
    Number.isInteger(position)
      ? position
      : null,
});

const sanitizeOptimizerAttraction = (place) => ({
  name: String(place.name || "").trim(),

  category:
    place.category || null,

  categories:
    Array.isArray(place.categories)
      ? place.categories
      : [],

  average_cost:
    Number(
      place.average_cost ??
      place.estimatedCost ??
      estimateCost(place.categories || [])
    ) || 0,

  estimated_duration:
    Number(
      place.estimated_duration ??
      place.estimatedDuration ??
      estimateDuration(place.categories || [])
    ) || 60,

  rating:
    Number(place.rating || 0),

  has_wiki_link:
    Boolean(
      place.has_wiki_link ||
      place.wikipedia ||
      place.wikidata
    ),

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

  opening_time:
    normalizeOptimizerTime(
      place.opening_time ??
      place.openingTime
    ),

  closing_time:
    normalizeOptimizerTime(
      place.closing_time ??
      place.closingTime
    ),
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
        Number(
  place.average_cost ??
  place.estimatedCost ??
  0
),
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

// Point 5: attractions-per-day scales with pool size instead of a hardcoded 3
const userCanAccessTrip = async (trip, userId) => {
  if (!userId || !trip) {
    return false;
  }

  const normalizedUserId =
    userId.toString();

  // Trip owner always has access
  if (
    trip.owner &&
    trip.owner.toString() === normalizedUserId
  ) {
    return true;
  }

  /*
   * In the current TripMember schema, existence of a document
   * means the user has joined the trip.
   *
   * Pending invitations should remain in the Invitation model
   * and should not create a TripMember document until accepted.
   */
  const membership =
    await TripMember.exists({
      tripId: trip._id,
      userId,
    });

  return Boolean(membership);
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
      return res.status(404).json({
        success: false,
        message: "Trip not found",
      });
    }

    const hasAccess = await userCanAccessTrip(trip, userId);

    if (!hasAccess) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to generate this itinerary",
      });
    }

    if (!Array.isArray(selectedPlaces) || selectedPlaces.length === 0) {
      return res.status(400).json({
        success: false,
        message:
          "Select at least one recommended place before generating the optimized trip.",
      });
    }

    const locations =
      await resolveAndPersistTripLocations(trip);

    const originLat =
      locations.origin.latitude;

    const originLon =
      locations.origin.longitude;

   

    const startDate = new Date(trip.startDate);
    const endDate = new Date(trip.endDate);

    const totalDays =
      Math.ceil(
        (endDate - startDate) /
          (1000 * 60 * 60 * 24)
      ) + 1;

    if (
      !Number.isInteger(totalDays) ||
      totalDays < 1
    ) {
      return res.status(400).json({
        success: false,
        message: "Trip dates are invalid.",
      });
    }

    /*
     * Selected-place-first architecture:
     * recommendations are generated separately around the destination;
     * this endpoint optimizes only places explicitly selected by the user.
     */
    const realAttractions =
      selectedPlaces
        .map(sanitizeOptimizerAttraction)
        .filter(
          (place) =>
            place.name &&
            Number.isFinite(place.latitude) &&
            Number.isFinite(place.longitude)
        );

    if (!realAttractions.length) {
      return res.status(400).json({
        success: false,
        message:
          "None of the selected places contain valid names and coordinates.",
      });
    }

    /*
     * De-duplicate selected POIs without re-running recommendation ranking.
     */
    const selectedByKey = new Map();

    for (const place of realAttractions) {
      const key =
        `${place.name.toLowerCase().trim()}_` +
        `${place.latitude.toFixed(5)}_` +
        `${place.longitude.toFixed(5)}`;

      if (!selectedByKey.has(key)) {
        selectedByKey.set(key, place);
      }
    }

    const optimizerAttractions =
      [...selectedByKey.values()];

    const pythonPayload = {
      preferences: {
        max_budget: Number(trip.budget || 0),
        interests: trip.tripType
          ? [trip.tripType]
          : [],
      },

      attractions:
        optimizerAttractions,

      /*
       * Critical distinction:
       * actual trip origin is matrix node 0.
       * For Nashik -> Pune, these are Nashik coordinates.
       */
      start_latitude:
        originLat,

      start_longitude:
        originLon,

      total_days:
        totalDays,

      daily_time_limit:
        getDailyTimeLimit(
          trip.travelStyle
        ),

      day_start_time:
        "09:00",

      day_end_time:
        "20:00",
    };

    const engineUrl =
      process.env.OPTIMIZER_URL ||
      "http://localhost:8000/generate-plan";

    let generatedPlan;

    try {
      const pythonResponse =
        await axios.post(
          engineUrl,
          pythonPayload,
          {
            timeout: 45000,
          }
        );

      generatedPlan =
        pythonResponse.data;
    } catch (engineError) {
      console.error(
        "Python optimizer error:",
        engineError.response?.data ||
        engineError.message
      );

      /*
       * No sequential slicing fallback.
       * Saving a fake "optimized" itinerary would violate the new engine contract.
       */
      return res.status(503).json({
        success: false,
        message:
          "Trip optimization engine is temporarily unavailable. Existing itinerary was not changed.",
      });
    }

    if (
      !generatedPlan ||
      !Array.isArray(generatedPlan.days) ||
      generatedPlan.days.length === 0
    ) {
      return res.status(502).json({
        success: false,
        message:
          "Trip optimizer returned an empty plan. Existing itinerary was not changed.",
      });
    }
const totalOptimizedPlaces =
  generatedPlan.days.reduce(
    (total, day) => {
      const route =
        Array.isArray(day.route)
          ? day.route
          : [];

      return total + route.length;
    },
    0
  );

if (totalOptimizedPlaces === 0) {
  return res.status(502).json({
    success: false,
    message:
      "Trip optimizer could not produce a feasible itinerary. Existing itinerary was not changed.",
  });
}
    /*
     * Validate the complete optimizer response before touching MongoDB.
     */
    for (const dayData of generatedPlan.days) {
      if (
        !Number.isInteger(Number(dayData.dayNumber)) ||
        !Array.isArray(dayData.route)
      ) {
        return res.status(502).json({
          success: false,
          message:
            "Trip optimizer returned an invalid day structure. Existing itinerary was not changed.",
        });
      }
const malformedPlace =
  dayData.route.find(
    (place) =>
      !place ||
      typeof place.name !== "string" ||
      !place.name.trim() ||
      !Number.isFinite(
        Number(place.latitude)
      ) ||
      !Number.isFinite(
        Number(place.longitude)
      ) ||
      !normalizeOptimizerTime(
        place.startTime
      ) ||
      !normalizeOptimizerTime(
        place.endTime
      )
  );
    
      if (malformedPlace) {
        return res.status(502).json({
          success: false,
          message:
            "Trip optimizer returned malformed route data. Existing itinerary was not changed.",
        });
      }
    }
const receivedDayNumbers =
  generatedPlan.days.map(
    (day) => Number(day.dayNumber)
  );

const uniqueDayNumbers =
  new Set(receivedDayNumbers);

const hasInvalidDayNumber =
  receivedDayNumbers.some(
    (dayNumber) =>
      !Number.isInteger(dayNumber) ||
      dayNumber < 1 ||
      dayNumber > totalDays
  );

if (
  hasInvalidDayNumber ||
  uniqueDayNumbers.size !==
    receivedDayNumbers.length
) {
  return res.status(502).json({
    success: false,
    message:
      "Trip optimizer returned duplicate or out-of-range day numbers. Existing itinerary was not changed.",
  });
}

if (
  generatedPlan.days.length !== totalDays
) {
  return res.status(502).json({
    success: false,
    message:
      "Trip optimizer returned an incomplete day plan. Existing itinerary was not changed.",
  });
}
    const itineraryDocs = [];
    const activityDocsByDay = [];

    for (const dayData of generatedPlan.days) {
      const dayNumber =
        Number(dayData.dayNumber);

      const currentDayDate =
        new Date(trip.startDate);

      currentDayDate.setDate(
        currentDayDate.getDate() +
        (dayNumber - 1)
      );

      const itineraryId =
        new mongoose.Types.ObjectId();

      itineraryDocs.push({
        _id: itineraryId,
        tripId: trip._id,
        dayNumber,
        date: currentDayDate,
      });

      const dayActivityDocs = [];

      /*
       * Do NOT call any local time-slot simulation here.
       * Python already performed forward schedule simulation.
       * Recalculating in Node would destroy road-time/time-window optimization.
       */
      for (const place of dayData.route) {
        const latitude =
          Number(place.latitude);

        const longitude =
          Number(place.longitude);

        const duration =
          Math.max(
            15,
            Math.min(
              Number(
                place.estimated_duration ??
                place.estimatedDuration
              ) || 60,
              480
            )
          );

        const startTime =
          getRouteStartTime(place);

        const endTime =
          startTime
            ? getRouteEndTime(
                place,
                startTime,
                duration
              )
            : null;

        if (!startTime || !endTime) {
          return res.status(502).json({
            success: false,
            message:
              `Trip optimizer did not provide a valid schedule for ${place.name}. Existing itinerary was not changed.`,
          });
        }

        const specificCategory =
          getMostSpecificCategory(
            place.categories ||
            [place.category].filter(Boolean)
          );

        const friendlyCategory =
          specificCategory
                      ? specificCategory
                .split(".")
                .pop()
                .replaceAll("_", " ")
            : place.category ||
              "attraction";

        dayActivityDocs.push({
          itineraryId,

          title:
            place.name.trim(),

          normalizedTitle:
            normalizeTitle(place.name),

          category:
            friendlyCategory,

          location:
            place.formatted ??
            `${latitude.toFixed(4)}, ${longitude.toFixed(4)}`,

          coordinates: {
            latitude,
            longitude,
          },

          description:
            `Optimized visit: ${duration} min. ` +
            `Category: ${
              specificCategory
                ? specificCategory.replace(/\./g, " > ")
                : friendlyCategory
            }.`,

          startTime,
          endTime,

          estimatedCost:
            Number(
              place.average_cost ??
              place.estimatedCost ??
              0
            ) || 0,

          estimatedDuration:
            duration,

          rating:
            Number(place.rating || 0),

          source:
            place.source ||
            "Geoapify",

          notes:
            [
              Number.isFinite(
                Number(
                  place.distanceFromPreviousKm ??
                  place.distance_from_previous_km
                )
              )
                ? `Previous leg: ${Number(
                    place.distanceFromPreviousKm ??
                    place.distance_from_previous_km
                  ).toFixed(2)} km`
                : null,

              Number.isFinite(
                Number(
                  place.travelTimeFromPreviousMinutes ??
                  place.travel_time_from_previous_minutes
                )
              )
                ? `${Math.round(
                    Number(
                      place.travelTimeFromPreviousMinutes ??
                      place.travel_time_from_previous_minutes
                    )
                  )} min travel`
                : null,
            ]
              .filter(Boolean)
              .join("; "),
        });
      }

      activityDocsByDay.push(
        dayActivityDocs
      );
    }

    const optimizationMetadata =
      buildOptimizationMetadata(
        generatedPlan
      );

    const generatedSummary =
      generatedPlan.tripSummary || {};

  const normalizedTripSummary = {
  totalDays,

  attractionsCovered:
    Number(
      generatedSummary.scheduledPlaces ??
      totalOptimizedPlaces
    ) || 0,

  totalEstimatedCost:
    optimizerAttractions.reduce(
      (sum, place) =>
        sum +
        Number(
          place.average_cost || 0
        ),
      0
    ),

  tripType:
    String(
      trip.tripType || ""
    ),

  effectiveBudget:
    Number(
      trip.budget || 0
    ),

  effectiveDailyTimeLimit:
    getDailyTimeLimit(
      trip.travelStyle
    ),

  originAware:
    true,

  selectedPlaces:
    Number(
      generatedSummary.selectedPlaces ??
      optimizerAttractions.length
    ),

  scheduledPlaces:
    Number(
      generatedSummary.scheduledPlaces ??
      totalOptimizedPlaces
    ),

  unscheduledPlaces:
    Number(
      generatedSummary.unscheduledPlaces ??
      0
    ),

  totalDistanceKm:
    Number(
      generatedSummary.totalDistanceKm ??
      0
    ),

  totalTravelMinutes:
    Number(
      generatedSummary.totalTravelMinutes ??
      0
    ),

  totalWaitMinutes:
    Number(
      generatedSummary.totalWaitMinutes ??
      0
    ),

  initialRouteDistanceKm:
    Number(
      generatedSummary.initialRouteDistanceKm ??
      0
    ),

  optimizedRouteDistanceKm:
    Number(
      generatedSummary.optimizedRouteDistanceKm ??
      0
    ),

  distanceReducedKm:
    Number(
      generatedSummary.distanceReducedKm ??
      0
    ),

  improvementPercent:
    Number(
      generatedSummary.improvementPercent ??
      0
    ),
};

    const session =
      await mongoose.startSession();

    let finalItinerary = [];

    try {
      await session.withTransaction(
        async () => {
          const oldItineraryIds = (
            await Itinerary.find(
              {
                tripId:
                  trip._id,
              },
              {
                _id: 1,
              }
            ).session(session)
          ).map(
            (day) =>
              day._id
          );

          if (
            oldItineraryIds.length
          ) {
            await Activity.deleteMany(
              {
                itineraryId: {
                  $in:
                    oldItineraryIds,
                },
              },
              {
                session,
              }
            );

            await Itinerary.deleteMany(
              {
                tripId:
                  trip._id,
              },
              {
                session,
              }
            );
          }

          await Itinerary.insertMany(
            itineraryDocs,
            {
              session,
            }
          );

          const allActivityDocs =
            activityDocsByDay.flat();

          const insertedActivities =
            allActivityDocs.length
              ? await Activity.insertMany(
                  allActivityDocs,
                  {
                    session,
                  }
                )
              : [];

          const activitiesByItineraryId =
            new Map();

          for (
            const activity of
            insertedActivities
          ) {
            const key =
              activity.itineraryId.toString();

            if (
              !activitiesByItineraryId.has(
                key
              )
            ) {
              activitiesByItineraryId.set(
                key,
                []
              );
            }

            activitiesByItineraryId
              .get(key)
              .push(activity);
          }

          finalItinerary =
            itineraryDocs.map(
              (day) => ({
                ...day,

                activities:
                  activitiesByItineraryId.get(
                    day._id.toString()
                  ) || [],
              })
            );

          await Trip.findByIdAndUpdate(
            trip._id,
            {
              aiGenerated:
                true,

              plannerVersion:
                "v3",

              tripSummary:
                normalizedTripSummary,

              optimizationMetadata,

              aiScore:
  Number(
    generatedPlan?.tripSummary
      ?.improvementPercent ??
    optimizationMetadata
      .improvementPercent ??
    0
  ),
            },
            {
              session,
            }
          );
        }
      );
    } catch (transactionError) {
      console.error(
        "AI trip creation transaction failed:",
        transactionError
      );

      return res.status(500).json({
        success: false,
        message:
          "Failed to save the optimized itinerary. Existing itinerary was not changed.",
      });
    } finally {
      await session.endSession();
    }
return res.status(201).json({
  success: true,

  message:
    "Optimized trip created successfully.",

  tripId:
    trip._id,

  origin: {
    name:
      trip.origin,

    ...locations.origin,
  },

  destination: {
    name:
      trip.destination,

    ...locations.destination,
  },

  optimization:
    generatedPlan.optimization ||
    null,

  tripSummary:
    normalizedTripSummary,

  unscheduledPlaces:
    Array.isArray(
      generatedPlan.unscheduledPlaces
    )
      ? generatedPlan.unscheduledPlaces
      : [],

  days:
    finalItinerary,
});}
     catch (error) {
    console.error(
      "Planner Engine Error:",
      error
    );

    return res
      .status(
        error.statusCode || 500
      )
      .json({
        success: false,
        message:
          error.message ||
          "Itinerary generation failed",
      });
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

    const hasAccess =
      await userCanAccessTrip(
        trip,
        userId
      );

    if (!hasAccess) {
      return res.status(403).json({
        success: false,
        message:
          "You are not authorized to view recommendations",
      });
    }

    const locations =
      await resolveAndPersistTripLocations(
        trip
      );

    const cityLat =
      Number(
        locations?.destination?.latitude
      );

    const cityLon =
      Number(
        locations?.destination?.longitude
      );

    if (
      !Number.isFinite(cityLat) ||
      !Number.isFinite(cityLon) ||
      (cityLat === 0 && cityLon === 0)
    ) {
      return res.status(422).json({
        success: false,
        message:
          "Destination coordinates could not be resolved.",
      });
    }

    const startDate =
      new Date(trip.startDate);

    const endDate =
      new Date(trip.endDate);

    const totalDays =
      Math.ceil(
        (endDate - startDate) /
          (1000 * 60 * 60 * 24)
      ) + 1;

    if (
      !Number.isInteger(totalDays) ||
      totalDays < 1
    ) {
      return res.status(400).json({
        success: false,
        message:
          "Trip dates are invalid.",
      });
    }

    const radius =
      getSearchRadius(totalDays);

    const retrievalResult =
      await fetchHybridCandidatePlaces({
        latitude: cityLat,
        longitude: cityLon,
        tripType: trip.tripType,
        radius,
      });

    const rawPlaces =
      Array.isArray(retrievalResult)
        ? retrievalResult
        : Array.isArray(
            retrievalResult?.places
          )
          ? retrievalResult.places
          : [];

    if (rawPlaces.length === 0) {
      return res.status(200).json({
        success: true,
        destination:
          trip.destination,
        tripType:
          trip.tripType,
        totalDays,
        count: 0,
        recommendations: [],
      });
    }

    const deduplicated =
      deduplicatePlaces(rawPlaces);

    const filtered =
      filterPlaces(
        deduplicated,
        trip.tripType
      );

    const ranked =
      rankPlaces(
        filtered,
        cityLat,
        cityLon,
        trip.tripType
      );

    const recommendations =
      await Promise.all(
        ranked.map(
          async (place) => {
            const image =
              await getPlaceImage(
                place.name
              );

            const rawEstimatedCost =
              Number(
                place.average_cost ??
                estimateCost(
                  place.categories || []
                )
              );

            const rawEstimatedDuration =
              Number(
                place.estimated_duration ??
                estimateDuration(
                  place.categories || []
                )
              );

            return {
              ...place,

              image,

              estimatedCost:
                Number.isFinite(
                  rawEstimatedCost
                )
                  ? Math.max(
                      0,
                      rawEstimatedCost
                    )
                  : 0,

              estimatedDuration:
                Number.isFinite(
                  rawEstimatedDuration
                )
                  ? Math.max(
                      15,
                      rawEstimatedDuration
                    )
                  : 60,
            };
          }
        )
      );

    return res.status(200).json({
      success: true,

      destination:
        trip.destination,

      tripType:
        trip.tripType,

      totalDays,

      count:
        recommendations.length,

      recommendations,
    });
  } catch (error) {
    console.error(
      "Recommendation Error:",
      error
    );

    return res.status(
      error.statusCode || 500
    ).json({
      success: false,
      message:
        error.message ||
        "Failed to fetch recommendations",
    });
  }
};

export const replanTripDay = async (req, res) => {
    return res.status(501).json({
    success: false,
    code: "REPLAN_DISABLED",
    message:
      "Day replanning is temporarily unavailable. You can still ask for nearby hotels, restaurants, cafes, and attractions.",
  });
  try {
    const { id } = req.params;

    const userId =
      getUserId(req);

    const {
      dayNumber,
      budgetMultiplier = 1,
      minimizeTravel = false,
      maxActivities = null,
      pace = null,
      preferredCategories = [],
      excludedCategories = [],
      lockedActivityIds = [],
    } = req.body;


    const normalizedDayNumber =
      Number(dayNumber);

    if (
      !Number.isInteger(
        normalizedDayNumber
      ) ||
      normalizedDayNumber < 1
    ) {
      return res.status(400).json({
        success: false,
        message:
          "A valid dayNumber is required.",
      });
    }


    const normalizedBudgetMultiplier =
      Number(budgetMultiplier);

    if (
      !Number.isFinite(
        normalizedBudgetMultiplier
      ) ||
      normalizedBudgetMultiplier <= 0
    ) {
      return res.status(400).json({
        success: false,
        message:
          "budgetMultiplier must be a positive number.",
      });
    }


    const normalizedMaxActivities =
      maxActivities === null ||
      maxActivities === undefined
        ? null
        : Number(maxActivities);

    if (
      normalizedMaxActivities !== null &&
      (
        !Number.isInteger(
          normalizedMaxActivities
        ) ||
        normalizedMaxActivities < 1
      )
    ) {
      return res.status(400).json({
        success: false,
        message:
          "maxActivities must be a positive integer.",
      });
    }


    const allowedPaces =
      new Set([
        "relaxed",
        "balanced",
        "packed",
      ]);

    const normalizedPace =
      pace === null ||
      pace === undefined ||
      pace === ""
        ? null
        : String(pace);

    if (
      normalizedPace !== null &&
      !allowedPaces.has(
        normalizedPace
      )
    ) {
      return res.status(400).json({
        success: false,
        message:
          "pace must be relaxed, balanced, or packed.",
      });
    }


    const normalizedPreferredCategories =
      Array.isArray(
        preferredCategories
      )
        ? [
            ...new Set(
              preferredCategories
                .map((value) =>
                  String(value)
                    .trim()
                    .toLowerCase()
                )
                .filter(Boolean)
            ),
          ]
        : [];


    const normalizedExcludedCategories =
      Array.isArray(
        excludedCategories
      )
        ? [
            ...new Set(
              excludedCategories
                .map((value) =>
                  String(value)
                    .trim()
                    .toLowerCase()
                )
                .filter(Boolean)
            ),
          ]
        : [];


    const normalizedLockedIds =
      Array.isArray(
        lockedActivityIds
      )
        ? [
            ...new Set(
              lockedActivityIds
                .map((value) =>
                  String(value)
                )
                .filter(
                  (value) =>
                    mongoose.Types.ObjectId.isValid(
                      value
                    )
                )
            ),
          ]
        : [];


    const trip =
      await Trip.findById(id);

    if (!trip) {
      return res.status(404).json({
        success: false,
        message:
          "Trip not found",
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
          "You are not authorized to replan this trip",
      });
    }


    const day =
      await Itinerary.findOne({
        tripId:
          trip._id,

        dayNumber:
          normalizedDayNumber,
      });

    if (!day) {
      return res.status(404).json({
        success: false,
        message:
          "Itinerary day not found",
      });
    }


    const existingActivities =
      await Activity.find({
        itineraryId:
          day._id,
      }).sort({
        startTime: 1,
      });


    const existingActivityIdSet =
      new Set(
        existingActivities.map(
          (activity) =>
            activity._id.toString()
        )
      );


    const invalidLockedIds =
      normalizedLockedIds.filter(
        (activityId) =>
          !existingActivityIdSet.has(
            activityId
          )
      );


    if (
      invalidLockedIds.length > 0
    ) {
      return res.status(400).json({
        success: false,
        message:
          "One or more locked activities do not belong to the selected day.",
        invalidLockedActivityIds:
          invalidLockedIds,
      });
    }


    const lockedIdSet =
      new Set(
        normalizedLockedIds
      );


    const lockedActivities =
      existingActivities.filter(
        (activity) =>
          lockedIdSet.has(
            activity._id.toString()
          )
      );


    const locations =
      await resolveAndPersistTripLocations(
        trip
      );

   const cityLat =
  Number(
    locations?.destination?.latitude
  );

const cityLon =
  Number(
    locations?.destination?.longitude
  );

if (
  !Number.isFinite(cityLat) ||
  !Number.isFinite(cityLon) ||
  (cityLat === 0 && cityLon === 0)
) {
  return res.status(422).json({
    success: false,
    message:
      "Destination coordinates could not be resolved.",
  });
}

    /*
     * Day 1 must route from the trip's actual origin (matrix node 0),
     * matching the behavior in createAITrip. Every other day routes
     * from the destination, since the traveler is already there.
     */
   const firstExistingActivity =
  existingActivities.find(
    (activity) =>
      hasValidCoordinates(
        activity.coordinates
      )
  );

const replanStartLat =
  normalizedDayNumber === 1
    ? Number(
        locations.origin.latitude
      )
    : firstExistingActivity
      ? Number(
          firstExistingActivity
            .coordinates.latitude
        )
      : cityLat;

const replanStartLon =
  normalizedDayNumber === 1
    ? Number(
        locations.origin.longitude
      )
    : firstExistingActivity
      ? Number(
          firstExistingActivity
            .coordinates.longitude
        )
      : cityLon;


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


    const radius =
      getSearchRadius(
        totalDays
      );


const retrievalResult =
  await fetchHybridCandidatePlaces({
    latitude: cityLat,
    longitude: cityLon,
    tripType: trip.tripType,
    radius,
  });

const rawPlaces =
  Array.isArray(retrievalResult)
    ? retrievalResult
    : Array.isArray(retrievalResult?.places)
      ? retrievalResult.places
      : [];
const deduplicated =
  rawPlaces.length > 0
    ? deduplicatePlaces(rawPlaces)
    : [];
if (deduplicated.length === 0) {
  return res.status(422).json({
    success: false,
    message:
      "No suitable places were found for replanning. Existing itinerary was not changed.",
  });
}
    


    const filtered =
      filterPlaces(
        deduplicated,
        trip.tripType
      );


    const ranked =
      rankPlaces(
        filtered,
        cityLat,
        cityLon,
        trip.tripType
      );


    const usedActivities =
      await Activity.aggregate([
        {
          $lookup: {
            from:
              "itineraries",

            localField:
              "itineraryId",

            foreignField:
              "_id",

            as:
              "itinerary",
          },
        },

        {
          $unwind:
            "$itinerary",
        },

        {
          $match: {
            "itinerary.tripId":
              trip._id,
          },
        },

        {
          $project: {
            title:
              1,

            normalizedTitle:
              1,
          },
        },
      ]);


    const usedTitles =
      new Set(
        usedActivities.map(
          (activity) =>
            normalizeTitle(
              activity.normalizedTitle ||
              activity.title
            )
        )
      );


    const currentDayTitles =
      new Set(
        existingActivities.map(
          (activity) =>
            normalizeTitle(
              activity.normalizedTitle ||
              activity.title
            )
        )
      );


    for (
      const title of
      currentDayTitles
    ) {
      usedTitles.delete(
        title
      );
    }


    const candidatePool =
      ranked
        .filter(
          (place) =>
            !usedTitles.has(
              normalizeTitle(
                place.name
              )
            )
        )
        .slice(
          0,
          60
        )
        .map(
          sanitizeOptimizerAttraction
        )
        .filter(
          (place) =>
            place.name &&
            Number.isFinite(
              place.latitude
            ) &&
            Number.isFinite(
              place.longitude
            )
        );


  const activityPositionMap =
  new Map(
    existingActivities.map(
      (activity, index) => [
        activity._id.toString(),
        index,
      ]
    )
  );

const lockedPayload =
  lockedActivities.map(
    (activity) =>
      buildLockedActivityPayload(
        activity,
        activityPositionMap.get(
          activity._id.toString()
        )
      )
  );

const invalidLockedCoordinates =
  lockedPayload.filter(
    (activity) =>
      !hasValidLatLon(
        activity.latitude,
        activity.longitude
      )
  );

if (
  invalidLockedCoordinates.length > 0
) {
  return res.status(422).json({
    success: false,
    message:
      "One or more locked activities do not contain valid coordinates. Existing itinerary was not changed.",
  });
}


    const constraints = {
      targetDay:
        normalizedDayNumber,

      budgetMultiplier:
        normalizedBudgetMultiplier,

      minimizeTravel:
        Boolean(
          minimizeTravel
        ),

      maxActivities:
        normalizedMaxActivities,

      pace:
        normalizedPace,

      preferredCategories:
        normalizedPreferredCategories,

      excludedCategories:
        normalizedExcludedCategories,

      lockedActivityIds:
        normalizedLockedIds,
    };


    const pythonPayload = {
     preferences: {
  max_budget:
    Number(
      trip.budget || 0
    ),

  interests:
    trip.tripType
      ? [trip.tripType]
      : [],
},

      attractions:
        candidatePool,

      start_latitude:
        replanStartLat,

      start_longitude:
        replanStartLon,

      total_days:
        1,

      daily_time_limit:
        getDailyTimeLimit(
          trip.travelStyle
        ),

      day_start_time:
        "09:00",

      day_end_time:
        "20:00",

      constraints: {
        target_day:
          normalizedDayNumber,

        budget_multiplier:
          normalizedBudgetMultiplier,

        minimize_travel:
          Boolean(
            minimizeTravel
          ),

        max_activities:
          normalizedMaxActivities,

        pace:
          normalizedPace,

        preferred_categories:
          normalizedPreferredCategories,

        excluded_categories:
          normalizedExcludedCategories,

        locked_activities:
          lockedPayload,
      },
    };


    const engineUrl =
      process.env.OPTIMIZER_URL ||
      "http://localhost:8000/generate-plan";


    let generatedPlan;

    try {
      const pythonResponse =
        await axios.post(
          engineUrl,
          pythonPayload,
          {
            timeout:
              30000,
          }
        );

      generatedPlan =
        pythonResponse.data;
        if (
  generatedPlan?.optimization
    ?.locksOnCorrectDays === false
) {
  return res.status(502).json({
    success: false,
    message:
      "AI optimizer reported invalid locked-activity day placement. Existing itinerary was not changed.",
  });
}
    } catch (engineError) {
      console.error(
        "Replan optimizer error:",
        engineError.response?.data ||
        engineError.message
      );

      return res.status(502).json({
        success: false,
        message:
          "AI optimizer is unavailable. Existing itinerary was not changed.",
      });
    }


 const optimizedDay =
  generatedPlan?.days?.[0];

if (
  !optimizedDay ||
  !Array.isArray(optimizedDay.route)
) {
  return res.status(502).json({
    success: false,
    message:
      "AI optimizer returned an invalid day plan. Existing itinerary was not changed.",
  });
}

if (
  Number(optimizedDay.dayNumber) !==
  normalizedDayNumber
) {
  return res.status(502).json({
    success: false,
    message:
      "AI optimizer returned the wrong target day. Existing itinerary was not changed.",
  });
}
if (
  optimizedDay.route.length === 0
) {
  return res.status(502).json({
    success: false,
    message:
      "AI optimizer returned an empty route. Existing itinerary was not changed.",
  });
}
const invalidRoutePlace =
  optimizedDay.route.find(
    (place) =>
      !place ||
      typeof place.name !== "string" ||
      !place.name.trim() ||
      !Number.isFinite(
        Number(place.latitude)
      ) ||
      !Number.isFinite(
        Number(place.longitude)
      )
  );

if (invalidRoutePlace) {
  return res.status(502).json({
    success: false,
    message:
      "AI optimizer returned malformed attraction data. Existing itinerary was not changed.",
  });
}
   




    const lockedNames =
      new Set(
        lockedActivities.map(
          (activity) =>
            normalizeTitle(
              activity.title
            )
        )
      );


    const returnedNames =
      new Set(
        optimizedDay.route.map(
          (place) =>
            normalizeTitle(
              place.name
            )
        )
      );


    const missingLocked =
      [
        ...lockedNames,
      ].filter(
        (name) =>
          !returnedNames.has(
            name
          )
      );


    if (
      missingLocked.length > 0
    ) {
      return res.status(502).json({
        success: false,
        message:
          "AI optimizer did not preserve all locked activities. Existing itinerary was not changed.",
        missingLockedActivities:
          missingLocked,
      });
    }


    /*
     * Preserve optimizer schedule.
     * Do not recalculate with Node distance math after road-matrix optimization.
     */
   const timeSlots =
  optimizedDay.route.map(
    (place) => ({
      time:
        getRouteStartTime(
          place
        ),

      label:
        place.name,

      place,
    })
  );
    if (
      timeSlots.some(
        (slot) =>
          !slot.time
      )
    ) {
      return res.status(502).json({
        success: false,
        message:
          "AI optimizer returned a route without valid schedule times. Existing itinerary was not changed.",
      });
    }


    const newActivities = [];


    for (
      const slot of
      timeSlots
    ) {
      

      const place =
        slot.place;


      const specificCategory =
        getMostSpecificCategory(
          place.categories
        );


      const friendlyCategory =
        specificCategory
          ? specificCategory
              .split(".")
              .pop()
              .replaceAll(
                "_",
                " "
              )
          : "attraction";


      const lockedMatch =
        lockedActivities.find(
          (activity) =>
            normalizeTitle(
              activity.title
            ) ===
            normalizeTitle(
              place.name
            )
        );


      const rawDuration =
  Number(
    place.estimated_duration ??
    place.estimatedDuration ??
    lockedMatch?.estimatedDuration ??
    60
  );

const duration =
  Number.isFinite(rawDuration)
    ? Math.max(
        15,
        Math.min(
          rawDuration,
          480
        )
      )
    : 60;


      const endTime =
        getRouteEndTime(
          place,
          slot.time,
          duration
        );


      if (!endTime) {
        return res.status(502).json({
          success: false,
          message:
            `AI optimizer did not provide a valid schedule for ${place.name}. Existing itinerary was not changed.`,
        });
      }


      newActivities.push({
        itineraryId:
          day._id,

        title:
          place.name,

        normalizedTitle:
          normalizeTitle(
            place.name
          ),

        category:
          friendlyCategory,

        location:
          place.formatted ??
          trip.destination,

        coordinates: {
          latitude:
            Number(
              place.latitude
            ),

          longitude:
            Number(
              place.longitude
            ),
        },

        description:
          lockedMatch
            ? lockedMatch.description
            : `Visit ${place.name}. Category: ${
                specificCategory
                  ? specificCategory.replace(
                      /\./g,
                      " > "
                    )
                  : "attraction"
              }.`,

        startTime:
          slot.time,

        endTime,

       estimatedCost:
  Number(
    place.average_cost ??
    lockedMatch?.estimatedCost ??
    0
  ) || 0,

        estimatedDuration:
          duration,

        rating:
  Number(
    place.rating ??
    lockedMatch?.rating ??
    0
  ) || 0,

        source:
          lockedMatch?.source ||
          "Geoapify",

        notes:
          lockedMatch?.notes ||
          "",
      });
    }


    const explanation =
      createReplanExplanation({
        constraints,

        beforeActivities:
          existingActivities,

        afterRoute:
          optimizedDay.route,

        lockedCount:
          lockedActivities.length,
      });


    const session =
      await mongoose.startSession();


    try {
      await session.withTransaction(
        async () => {
          await Activity.deleteMany(
            {
              itineraryId:
                day._id,
            },
            {
              session,
            }
          );


          if (
            newActivities.length > 0
          ) {
            await Activity.insertMany(
              newActivities,
              {
                session,
              }
            );
          }
        }
      );
    } catch (transactionError) {
      console.error(
        "Replan transaction failed:",
        transactionError
      );

      return res.status(500).json({
        success: false,
        message:
          "Failed to save replanned day. Existing itinerary was not changed.",
      });
    } finally {
      await session.endSession();
    }


   const updatedActivities =
  await Activity.find({
    itineraryId: day._id,
  }).sort({
    startTime: 1,
  });

const maxActivitiesConstraintSatisfied =
  generatedPlan?.tripSummary
    ?.maxActivitiesConstraintSatisfied ??
  null;

return res.status(200).json({
  success: true,

  message:
    "Trip day replanned successfully.",

  tripId:
    trip._id,

  dayNumber:
    normalizedDayNumber,

  constraints,

  explanation,

  maxActivitiesConstraintSatisfied,

  optimization:
    generatedPlan.optimization || null,

  tripSummary:
    generatedPlan.tripSummary || null,

  activities:
    updatedActivities,
});
  } catch (error) {
    console.error(
      "Replan Error:",
      error
    );

    return res.status(500).json({
      success: false,
      message:
        "Failed to replan trip day",
    });
  }
};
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

if (
  intent.intent ===
  "REPLAN_DAY"
) {
  return res.status(200).json({
    success: true,

    intent:
      "REPLAN_DAY",

    action:
      "REPLAN_UNAVAILABLE",

    interpretedIntent:
      intent,

    message:
      "Day replanning is temporarily unavailable. You can still ask for nearby hotels, restaurants, cafes, and attractions.",
  });
}
    // Pure replanning request — no discovery component at all.
    

    // From here on we're doing discovery — either the whole message was
    // a discovery request (DISCOVER_NEARBY), or it was a COMBINED
    // request and we run the discovery half now while flagging the
    // replan half for the client to forward separately.
    const isCombined = intent.intent === "COMBINED";
    const discoveryIntent = isCombined ? intent.discovery : intent;

    if (!discoveryIntent) {
      return res.status(502).json({
        success: false,
        message:
          "AI copilot returned an unrecognized intent.",
      });
    }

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
            discoveryIntent.radiusKm *
            1000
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
              action: "REPLAN_UNAVAILABLE",
              instruction:
                intent.replan?.instruction || message,
              message:
                  "Nearby discovery suggestions are available, but day replanning is temporarily disabled.",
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

export const getTripItinerary = async (req, res) => {
  try {
    const { id } = req.params;

    const userId =
      getUserId(req);

    const trip =
      await Trip.findById(id);

    if (!trip) {
      return res.status(404).json({
        success: false,
        message: "Trip not found",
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
          "You are not authorized to view this itinerary",
      });
    }

    const days =
      await Itinerary.find({
        tripId: trip._id,
      })
        .sort({
          dayNumber: 1,
        })
        .lean();

    const itineraryIds =
      days.map(
        (day) => day._id
      );

    const activities =
      itineraryIds.length > 0
        ? await Activity.find({
            itineraryId: {
              $in: itineraryIds,
            },
          })
            .sort({
              startTime: 1,
            })
            .lean()
        : [];

    const activitiesByDay =
      new Map();

    for (
      const activity
      of activities
    ) {
      const key =
        activity.itineraryId
          .toString();

      if (
        !activitiesByDay.has(key)
      ) {
        activitiesByDay.set(
          key,
          []
        );
      }

      activitiesByDay
        .get(key)
        .push(activity);
    }

    const formattedDays =
      days.map((day) => ({
        ...day,

        activities:
          activitiesByDay.get(
            day._id.toString()
          ) || [],
      }));

    return res.status(200).json({
      success: true,

      trip: {
        _id: trip._id,
        title: trip.title,
        origin: trip.origin,
        destination:
          trip.destination,
        startDate:
          trip.startDate,
        endDate:
          trip.endDate,
        tripType:
          trip.tripType,
        budget:
          trip.budget,
        travelStyle:
          trip.travelStyle,
        aiGenerated:
          trip.aiGenerated,
        plannerVersion:
          trip.plannerVersion,
        tripSummary:
          trip.tripSummary,
        aiScore:
          trip.aiScore,
      },

      days:
        formattedDays,
    });

  } catch (error) {
    console.error(
      "Get Trip Itinerary Error:",
      error
    );

    return res.status(500).json({
      success: false,
      message:
        "Failed to fetch trip itinerary",
    });
  }
};