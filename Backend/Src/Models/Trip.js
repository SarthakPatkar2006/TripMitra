import mongoose from "mongoose";

const tripSchema =
  new mongoose.Schema(
    {
      title: {
        type: String,
        required: true,
        trim: true,
      },

      /*
       * User-entered starting location.
       *
       * Example:
       * "Nashik"
       */
      origin: {
        type: String,
        required: [
          true,
          "Please provide a starting location",
        ],
        trim: true,
      },

      /*
       * Geocoded origin metadata.
       *
       * Filled by backend after resolving
       * trip.origin through geocoding API.
       *
       * Used by:
       * - origin-aware routing
       * - travel matrix
       * - first POI selection
       * - road-time optimization
       */
      originLocation: {
        formattedAddress: {
          type: String,
          default: null,
        },

        latitude: {
          type: Number,
          default: null,
          min: -90,
          max: 90,
        },

        longitude: {
          type: Number,
          default: null,
          min: -180,
          max: 180,
        },

        provider: {
          type: String,
          default: null,
        },

        resolvedAt: {
          type: Date,
          default: null,
        },
      },

      /*
       * User-entered destination.
       *
       * Example:
       * "Pune"
       */
      destination: {
        type: String,
        required: true,
        trim: true,
      },

      /*
       * Geocoded destination metadata.
       *
       * You should store this too.
       * Otherwise every recommendation request
       * may geocode Pune repeatedly.
       */
      destinationLocation: {
        formattedAddress: {
          type: String,
          default: null,
        },

        latitude: {
          type: Number,
          default: null,
          min: -90,
          max: 90,
        },

        longitude: {
          type: Number,
          default: null,
          min: -180,
          max: 180,
        },

        provider: {
          type: String,
          default: null,
        },

        resolvedAt: {
          type: Date,
          default: null,
        },
      },

      tripType: {
        type: String,

        enum: [
          "adventure",
          "historical",
          "nature",
          "beach",
          "religious",
          "food",
          "wildlife",
          "romantic",
          "family",
          "luxury",
          "solo",
          "mix",
        ],
      },

      startDate: {
        type: Date,
        required: true,
      },

      endDate: {
        type: Date,
        required: true,
      },

      budget: {
        type: Number,
        required: true,
        min: 0,
      },

      description: {
        type: String,
        default: "",
      },

      owner: {
        type:
          mongoose.Schema.Types.ObjectId,

        ref: "User",

        required: true,
      },

      status: {
        type: String,

        enum: [
          "planning",
          "active",
          "completed",
          "cancelled",
        ],

        default: "planning",
      },

      travelStyle: {
        type: String,

        enum: [
          "relaxed",
          "budget",
          "balanced",
          "packed",
          "luxury",
        ],

        default: "balanced",
      },

      transportPreference: {
        type: String,

        enum: [
          "public",
          "cab",
          "rental",
        ],

        default: "public",
      },

      accommodationType: {
        type: String,

        enum: [
          "hostel",
          "hotel",
          "resort",
        ],

        default: "hotel",
      },

      accommodationLocation: {
        address: { type: String, default: null },
        latitude: { type: Number, default: null, min: -90, max: 90 },
        longitude: { type: Number, default: null, min: -180, max: 180 },
      },
      localMode: { type: String, enum: ["drive", "walk", "bicycle"], default: "drive" },

      numberOfTravelers: {
        type: Number,
        default: 1,
        min: 1,
      },

      /*
       * AI / planner state
       */
      aiGenerated: {
        type: Boolean,
        default: false,
      },

      plannerVersion: {
        type: String,

        /*
         * New constraint-aware engine.
         */
        default: "v3",
      },

      /*
       * High-level generated trip summary.
       */
      tripSummary: {
        totalDays: {
          type: Number,
          default: 0,
        },

        attractionsCovered: {
          type: Number,
          default: 0,
        },


        tripType: {
          type: String,
          default: "",
        },


        effectiveDailyTimeLimit: {
          type: Number,
          default: 0,
        },

        originAware: {
          type: Boolean,
          default: false,
        },
        intercityTransferSeparate: { type: Boolean, default: false },
        routeOnly: { type: Boolean, default: false },
        hotelAnchored: { type: Boolean, default: false },
        matrixProvider: { type: String, default: "unknown" },
        qualityDiagnostics: { type: mongoose.Schema.Types.Mixed, default: null },
        unscheduledPlaceNames: { type: [String], default: [] },
      },

      /*
       * ==================================================
       * Optimization metadata
       * ==================================================
       *
       * Persist measurable engine performance.
       */
      optimizationMetadata: {
        algorithm: {
          type: String,
          default: null,
        },

        /*
         * Examples:
         *
         * redis_road_edges
         * osrm_road_matrix
         * haversine_fallback
         */
        matrixSource: {
          type: String,
          default: null,
        },

        cacheHitEdges: {
          type: Number,
          default: 0,
        },

        requiredEdges: {
          type: Number,
          default: 0,
        },

        baselineObjective: {
          type: Number,
          default: null,
        },

        optimizedObjective: {
          type: Number,
          default: null,
        },

        improvementPercent: {
          type: Number,
          default: 0,
        },

        totalDistanceKm: {
          type: Number,
          default: 0,
        },

        totalTravelMinutes: {
          type: Number,
          default: 0,
        },


        overloadMinutes: {
          type: Number,
          default: 0,
        },

        timeWindowViolationMinutes: {
          type: Number,
          default: 0,
        },

        backtrackingPenalty: {
          type: Number,
          default: 0,
        },

        uncoveredCount: {
          type: Number,
          default: 0,
        },

        optimizedAt: {
          type: Date,
          default: null,
        },
      },

      /*
       * Keep existing field for compatibility.
       *
       * We can later redefine aiScore from
       * actual optimization quality.
       */
      aiScore: {
        type: Number,
        default: 0,
      },
    },

    {
      timestamps: true,
    }
  );


/*
 * Useful indexes.
 */
tripSchema.index({
  owner: 1,
  createdAt: -1,
});

tripSchema.index({
  owner: 1,
  status: 1,
});


const Trip =
  mongoose.models.Trip ||
  mongoose.model(
    "Trip",
    tripSchema
  );

export default Trip;
