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
import { extractAICopilotIntent } from "../Services/aiReplanIntent.service.js";

import {
  getTripFinanceSummary,
} from "../Services/finance.service.js";
import {
  fetchHybridCandidatePlaces,
} from "../Services/placeRetrievalOrchestrator.service.js";

import {
  fetchNearbyPlaces,
} from "../Services/retrieval.service.js";
const getUserId = (req) => req.user?._id || req.user?.id || null;

const hasValidCoordinates = (location) =>
  Number.isFinite(Number(location?.latitude)) &&
  Number.isFinite(Number(location?.longitude));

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
  const optimization = generatedPlan?.optimization || {};
  const matrix = optimization.matrix || {};

  return {
    algorithm: optimization.algorithm || null,
    matrixSource: matrix.source || null,
    cacheHitEdges: Number(matrix.cacheHitEdges || 0),
    requiredEdges: Number(matrix.requiredEdges || 0),
    baselineObjective:
      Number.isFinite(Number(optimization.baselineObjective))
        ? Number(optimization.baselineObjective)
        : null,
    optimizedObjective:
      Number.isFinite(Number(optimization.optimizedObjective))
        ? Number(optimization.optimizedObjective)
        : null,
    improvementPercent: Number(
      optimization.objectiveImprovementPercent ??
      optimization.improvementPercent ??
      0
    ),
    totalDistanceKm: Number(optimization.totalDistanceKm || 0),
    totalTravelMinutes: Number(optimization.totalTravelMinutes || 0),
    budgetViolation: Number(optimization.budgetViolation || 0),
    overloadMinutes: Number(optimization.overloadMinutes || 0),
    timeWindowViolationMinutes: Number(
      optimization.timeWindowViolationMinutes || 0
    ),
    backtrackingPenalty: Number(
      optimization.backtrackingPenalty || 0
    ),
    uncoveredCount: Number(optimization.uncoveredCount || 0),
    optimizedAt: new Date(),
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

    const destinationLat =
      locations.destination.latitude;

    const destinationLon =
      locations.destination.longitude;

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
            !Number.isFinite(Number(place.latitude)) ||
            !Number.isFinite(Number(place.longitude))
        );

      if (malformedPlace) {
        return res.status(502).json({
          success: false,
          message:
            "Trip optimizer returned malformed route data. Existing itinerary was not changed.",
        });
      }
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
      totalDays:
        Number(
          generatedSummary.totalDays ??
          totalDays
        ) || totalDays,

      attractionsCovered:
        Number(
          generatedSummary.attractionsCovered ??
          optimizerAttractions.length
        ) || 0,

      totalEstimatedCost:
        Number(
          generatedSummary.totalEstimatedCost ??
          optimizerAttractions.reduce(
            (sum, place) =>
              sum +
              Number(place.average_cost || 0),
            0
          )
        ) || 0,

      tripType:
        String(
          generatedSummary.tripType ??
          trip.tripType ??
          ""
        ),

      effectiveBudget:
        Number(
          generatedSummary.effectiveBudget ??
          trip.budget ??
          0
        ) || 0,

      effectiveDailyTimeLimit:
        Number(
          generatedSummary.effectiveDailyTimeLimit ??
          getDailyTimeLimit(
            trip.travelStyle
          )
        ) || 0,

      originAware:
        true,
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
                  generatedPlan.tripScore ||
                  optimizationMetadata.improvementPercent ||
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

      days:
        finalItinerary,
    });
  } catch (error) {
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

    const hasAccess = await userCanAccessTrip(trip, userId);

    if (!hasAccess) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to view recommendations",
      });
    }

    const locations =
      await resolveAndPersistTripLocations(trip);

    /*
     * Recommendation retrieval remains destination-centered.
     * Origin is used only by the optimization engine.
     */
    const cityLat =
      locations.destination.latitude;

    const cityLon =
      locations.destination.longitude;

    const startDate = new Date(trip.startDate);
    const endDate = new Date(trip.endDate);

    const totalDays =
      Math.ceil(
        (endDate - startDate) /
          (1000 * 60 * 60 * 24)
      ) + 1;

    const radius =
      getSearchRadius(totalDays);

    const rawPlaces =
      await fetchHybridCandidatePlaces({
        latitude: cityLat,
        longitude: cityLon,
        tripType: trip.tripType,
        radius,
      });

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

            return {
              ...place,

              image,

              estimatedCost:
                Number(
                  place.average_cost ??
                  estimateCost(
                    place.categories || []
                  )
                ) || 0,

              estimatedDuration:
                Number(
                  place.estimated_duration ??
                  estimateDuration(
                    place.categories || []
                  )
                ) || 60,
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

    return res.status(500).json({
      success: false,
      message:
        "Failed to fetch recommendations",
    });
  }
};

export const replanTripDay = async (req, res) => {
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
      locations.destination.latitude;

    const cityLon =
      locations.destination.longitude;

    /*
     * Day 1 must route from the trip's actual origin (matrix node 0),
     * matching the behavior in createAITrip. Every other day routes
     * from the destination, since the traveler is already there.
     */
    const replanStartLat =
      normalizedDayNumber === 1
        ? locations.origin.latitude
        : cityLat;

    const replanStartLon =
      normalizedDayNumber === 1
        ? locations.origin.longitude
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


    const rawPlaces =
      await fetchHybridCandidatePlaces({
        latitude:
          cityLat,

        longitude:
          cityLon,

        tripType:
          trip.tripType,

        radius,
      });


    const deduplicated =
      deduplicatePlaces(
        rawPlaces
      );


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


    const lockedPayload =
      lockedActivities
        .map(
          buildLockedActivityPayload
        )
        .filter(
          (activity) =>
            Number.isFinite(
              Number(
                activity.latitude
              )
            ) &&
            Number.isFinite(
              Number(
                activity.longitude
              )
            )
        );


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
            trip.budget
          ),

        interests: [
          trip.tripType,
        ],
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
      !Array.isArray(
        optimizedDay.route
      )
    ) {
      return res.status(502).json({
        success: false,
        message:
          "AI optimizer returned an invalid day plan. Existing itinerary was not changed.",
      });
    }


    const malformedPlace =
      optimizedDay.route.find(
        (place) =>
          !place ||
          typeof place.name !==
            "string" ||
          !place.name.trim() ||
          !Number.isFinite(
            Number(
              place.latitude
            )
          ) ||
          !Number.isFinite(
            Number(
              place.longitude
            )
          )
      );


    if (malformedPlace) {
      return res.status(502).json({
        success: false,
        message:
          "AI optimizer returned malformed route data. Existing itinerary was not changed.",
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
            getRouteStartTime(place),
          label:
            place.name,
          place,
          isMeal:
            false,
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
      if (
        slot.isMeal
      ) {
        const mealDuration = 60;

        const mealEndTime =
          minutesToTime(
            timeToMinutes(slot.time) + mealDuration
          );

        newActivities.push({
          itineraryId:
            day._id,

          title:
            slot.label,

          normalizedTitle:
            normalizeTitle(
              slot.label
            ),

          category:
            "meal",

          location:
            trip.destination,

          coordinates: {
            latitude:
              cityLat,

            longitude:
              cityLon,
          },

          description:
            `${slot.label} break`,

          startTime:
            slot.time,

          endTime:
            mealEndTime,

          estimatedCost:
            300,

          estimatedDuration:
            mealDuration,

          source:
            "system",
        });

        continue;
      }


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


      const duration =
        Number(
          place.estimated_duration ||
          lockedMatch?.estimatedDuration ||
          60
        );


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
            place.average_cost ||
            lockedMatch?.estimatedCost ||
            0
          ),

        estimatedDuration:
          duration,

        rating:
          Number(
            place.rating ||
            lockedMatch?.rating ||
            0
          ),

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
        itineraryId:
          day._id,
      }).sort({
        startTime:
          1,
      });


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

export const copilotTripAction = async (req, res) => {
  try {
    const { id } =
      req.params;


    const userId =
      getUserId(req);


    const {
      message,
      currentDayNumber,
      currentActivityId,
    } = req.body;


    if (
      !message ||
      typeof message !== "string" ||
      !message.trim()
    ) {
      return res.status(400).json({
        success: false,
        message:
          "A message is required.",
      });
    }


    const trip =
      await Trip.findById(
        id
      );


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
          "You are not authorized to use Trip Copilot for this trip",
      });
    }


    const intent =
      await extractAICopilotIntent(
        message
      );


    if (
      !intent ||
      intent.action ===
        "unsupported"
    ) {
      return res.status(400).json({
        success: false,
        message:
          "I could not understand that trip request.",
      });
    }


    /*
     * =========================================================
     * REPLAN FLOW
     * =========================================================
     */
    if (
      intent.action ===
      "replan"
    ) {
      const targetDay =
        Number(
          intent.dayNumber ??
          currentDayNumber
        );


      if (
        !Number.isInteger(
          targetDay
        ) ||
        targetDay < 1
      ) {
        return res.status(400).json({
          success: false,
          message:
            "Please specify which day you want to replan.",
        });
      }


      req.body = {
        dayNumber:
          targetDay,

        budgetMultiplier:
          intent.budgetMultiplier ??
          1,

        minimizeTravel:
          intent.minimizeTravel ??
          false,

        maxActivities:
          intent.maxActivities ??
          null,

        pace:
          intent.pace ??
          null,

        preferredCategories:
          intent.preferredCategories ??
          [],

        excludedCategories:
          intent.excludedCategories ??
          [],

        lockedActivityIds:
          intent.lockedActivityIds ??
          [],
      };


      return replanTripDay(
        req,
        res
      );
    }


    /*
     * =========================================================
     * DISCOVERY FLOW
     * =========================================================
     */

    const discoveryIntent =
      intent;


    const normalizedDayNumber =
      Number(
        discoveryIntent.dayNumber ??
        currentDayNumber
      );


    let day =
      null;


    if (
      Number.isInteger(
        normalizedDayNumber
      ) &&
      normalizedDayNumber > 0
    ) {
      day =
        await Itinerary.findOne({
          tripId:
            trip._id,

          dayNumber:
            normalizedDayNumber,
        });
    }


    let currentActivity =
      null;


    if (
      currentActivityId &&
      mongoose.Types.ObjectId.isValid(
        currentActivityId
      )
    ) {
      currentActivity =
        await Activity.findById(
          currentActivityId
        );
    }


    let anchorLatitude =
      null;


    let anchorLongitude =
      null;


    let anchorSource =
      null;


    /*
     * 1. Explicit "near X"
     */
    if (
      discoveryIntent.nearText
    ) {
      const resolvedNear =
        await resolveDestination(
          `${discoveryIntent.nearText}, ${trip.destination}`
        );


      if (resolvedNear) {
        anchorLatitude =
          Number(
            resolvedNear.latitude
          );

        anchorLongitude =
          Number(
            resolvedNear.longitude
          );

        anchorSource =
          "explicit_near_text";
      }
    }


    /*
     * 2. Current activity
     */
    if (
      !Number.isFinite(
        anchorLatitude
      ) &&
      currentActivity?.coordinates
        ?.latitude != null &&
      currentActivity?.coordinates
        ?.longitude != null
    ) {
      anchorLatitude =
        Number(
          currentActivity
            .coordinates
            .latitude
        );

      anchorLongitude =
        Number(
          currentActivity
            .coordinates
            .longitude
        );

      anchorSource =
        "current_activity";
    }


    /*
     * 3. Last activity in day
     */
    if (
      !Number.isFinite(
        anchorLatitude
      ) &&
      day
    ) {
      const lastActivity =
        await Activity.findOne({
          itineraryId:
            day._id,

          "coordinates.latitude": {
            $ne: null,
          },

          "coordinates.longitude": {
            $ne: null,
          },
        }).sort({
          startTime:
            -1,
        });


      if (lastActivity) {
        anchorLatitude =
          Number(
            lastActivity
              .coordinates
              .latitude
          );

        anchorLongitude =
          Number(
            lastActivity
              .coordinates
              .longitude
          );

        anchorSource =
          "last_activity";
      }
    }


    /*
     * 4. Destination fallback
     */
    if (
      !Number.isFinite(
        anchorLatitude
      ) ||
      !Number.isFinite(
        anchorLongitude
      )
    ) {
      const locations =
        await resolveAndPersistTripLocations(
          trip
        );

      anchorLatitude =
        Number(
          locations.destination.latitude
        );

      anchorLongitude =
        Number(
          locations.destination.longitude
        );

      anchorSource =
        "destination";
    }


    /*
     * =========================================================
     * Nearby discovery
     * =========================================================
     */

    const placeType =
      discoveryIntent.placeType ||
      "restaurant";


    const radius =
      Math.max(
        300,
        Math.min(
          Number(
            discoveryIntent.radiusMeters
          ) ||
          3000,
          10000
        )
      );


    const requestedLimit =
      Math.max(
        1,
        Math.min(
          Number(
            discoveryIntent.limit
          ) ||
          8,
          20
        )
      );


    const nearbyPlaces =
      await fetchNearbyPlaces({
        latitude:
          anchorLatitude,

        longitude:
          anchorLongitude,

        placeType,

        radius,

        limit:
          Math.max(
            requestedLimit * 3,
            12
          ),
      });


    /*
     * =========================================================
     * Exclude already-used itinerary places
     * =========================================================
     */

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


    const unseenPlaces =
      nearbyPlaces.filter(
        (place) =>
          !usedTitles.has(
            normalizeTitle(
              place.name
            )
          )
      );


    /*
     * =========================================================
     * Budget-aware filtering
     * =========================================================
     */

    let filteredPlaces =
      unseenPlaces;


    if (
      discoveryIntent.budgetAware
    ) {
      const financeSummary =
        await getTripFinanceSummary(
          trip._id
        );


      const remainingBudget =
        Number(
          financeSummary
            .remainingBudget ||
          0
        );


      filteredPlaces =
        filteredPlaces.filter(
          (place) => {
            const estimatedCost =
              Number(
                place.estimatedCost ??
                estimateDiscoveryCost(
                  placeType
                )
              );


            return (
              estimatedCost <=
              remainingBudget
            );
          }
        );
    }


    /*
     * =========================================================
     * Final recommendation shaping
     * =========================================================
     */

    const recommendations =
      filteredPlaces
        .slice(
          0,
          requestedLimit
        )
        .map(
          (place) => ({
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

            estimatedCost:
              Number(
                place.estimatedCost ??
                estimateDiscoveryCost(
                  placeType
                )
              ),

            estimatedDuration:
              Number(
                place.estimatedDuration ??
                estimateDiscoveryDuration(
                  placeType
                )
              ),

            rating:
              Number(
                place.rating ||
                0
              ),

            placeType,

            source:
              place.source ||
              "Geoapify",

            website:
              place.website ||
              null,

            phone:
              place.phone ||
              null,
          })
        );


    return res.status(200).json({
      success:
        true,

      mode:
        "discovery",

      intent:
        discoveryIntent,

      anchor: {
        latitude:
          anchorLatitude,

        longitude:
          anchorLongitude,

        source:
          anchorSource,
      },

      recommendations,

      message:
        recommendations.length
          ? `Found ${recommendations.length} nearby ${placeType} options.`
          : `No suitable nearby ${placeType} options were found.`,
    });
  } catch (error) {
    console.error(
      "Copilot Message Error:",
      error
    );


    return res.status(500).json({
      success:
        false,

      message:
        "Trip Copilot failed to process the request.",
    });
  }
};

export const addCopilotSuggestion = async (req, res) => {
  try {
    const { id } =
      req.params;


    const userId =
      getUserId(req);


    const {
      dayNumber,
      place,
    } =
      req.body;


    const normalizedDayNumber =
      Number(
        dayNumber
      );


    if (
      !Number.isInteger(
        normalizedDayNumber
      ) ||
      normalizedDayNumber < 1
    ) {
      return res.status(400).json({
        success:
          false,

        message:
          "A valid dayNumber is required.",
      });
    }


    if (
      !place ||
      typeof place !==
        "object"
    ) {
      return res.status(400).json({
        success:
          false,

        message:
          "A valid place is required.",
      });
    }


    const placeName =
      String(
        place.name ||
        ""
      ).trim();


    const latitude =
      Number(
        place.latitude
      );


    const longitude =
      Number(
        place.longitude
      );


    if (
      !placeName ||
      !Number.isFinite(
        latitude
      ) ||
      !Number.isFinite(
        longitude
      )
    ) {
      return res.status(400).json({
        success:
          false,

        message:
          "Place name and valid coordinates are required.",
      });
    }


    const trip =
      await Trip.findById(
        id
      );


    if (!trip) {
      return res.status(404).json({
        success:
          false,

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
        success:
          false,

        message:
          "You are not authorized to modify this trip",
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
        success:
          false,

        message:
          "Itinerary day not found",
      });
    }


    const normalizedPlaceTitle =
      normalizeTitle(
        placeName
      );


    const existingActivities =
      await Activity.find({
        itineraryId:
          day._id,
      }).sort({
        startTime:
          1,
      });


    const duplicate =
      existingActivities.find(
        (activity) =>
          normalizeTitle(
            activity.normalizedTitle ||
            activity.title
          ) ===
          normalizedPlaceTitle
      );


    if (duplicate) {
      return res.status(409).json({
        success:
          false,

        message:
          "This place already exists in the selected day.",
      });
    }


    const duration =
      Math.max(
        15,
        Math.min(
          Number(
            place.estimatedDuration ??
            place.estimated_duration ??
            60
          ),
          480
        )
      );

const rawEstimatedCost =
  Number(
    place.estimatedCost ??
    place.average_cost ??
    0
  );

const estimatedCost =
  Number.isFinite(rawEstimatedCost)
    ? Math.max(0, rawEstimatedCost)
    : 0;
    

    const explicitStart =
      timeToMinutes(
        place.startTime
      );


    let startMinutes =
      explicitStart;


    if (
      startMinutes === null
    ) {
      let latestEnd =
        9 * 60;


      for (
        const activity of
        existingActivities
      ) {
        const activityStart =
          timeToMinutes(
            activity.startTime
          );


        if (
          activityStart === null
        ) {
          continue;
        }


        const activityDuration =
          Math.max(
            0,
            Number(
              activity.estimatedDuration ||
              60
            )
          );


        latestEnd =
          Math.max(
            latestEnd,
            activityStart +
            activityDuration
          );
      }


      startMinutes =
        latestEnd +
        15;
    }


    if (
      startMinutes +
      duration >
      DAY_END_MINUTES
    ) {
      return res.status(409).json({
        success:
          false,

        message:
          "This activity does not fit within the selected day.",
      });
    }


    const specificCategory =
      getMostSpecificCategory(
        Array.isArray(
          place.categories
        )
          ? place.categories
          : []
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
        : place.placeType ||
          "attraction";


    const activity =
      await Activity.create({
        itineraryId:
          day._id,

        title:
          placeName,

        normalizedTitle:
          normalizedPlaceTitle,

        category:
          friendlyCategory,

        location:
          place.formatted ||
          trip.destination,

        coordinates: {
          latitude,
          longitude,
        },

        description:
          place.description ||
          `Added by Trip Copilot. Category: ${
            specificCategory
              ? specificCategory.replace(
                  /\./g,
                  " > "
                )
              : friendlyCategory
          }.`,

        startTime:
          minutesToTime(
            startMinutes
          ),

        estimatedCost,

        estimatedDuration:
          duration,

        rating:
          Number(
            place.rating ||
            0
          ),

        source:
          place.source ||
          "Trip Copilot",

        notes:
          "Added from Trip Copilot recommendation",
      });


    return res.status(201).json({
      success:
        true,

      message:
        `${placeName} added to Day ${normalizedDayNumber}.`,

      activity,
    });
  } catch (error) {
    console.error(
      "Add Copilot Suggestion Error:",
      error
    );


    return res.status(500).json({
      success:
        false,

      message:
        "Failed to add Copilot suggestion.",
    });
  }
};