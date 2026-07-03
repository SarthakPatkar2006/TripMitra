import mongoose from "mongoose";

const tripSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: true,
      trim: true
    },
    origin: {
      type: String,
      required: [true, "Please provide a starting location"],
      trim: true
    },
    destination: {
      type: String,
      required: true,
      trim: true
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
    "luxury"
  ]
    },
    startDate: {
      type: Date,
      required: true
    },
    endDate: {
      type: Date,
      required: true
    },
    budget: {
      type: Number,
      required: true,
      min: 0
    },
    description: {
      type: String,
      default: ""
    },
    owner: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true
    },
    status: {
      type: String,
      enum: ["planning", "active", "completed", "cancelled"],
      default: "planning"
    },
    travelStyle: {
      type: String,
      enum: ["relaxed", "budget", "balanced", "packed", "luxury"],
      default: "balanced"
    },
    transportPreference: {
      type: String,
      enum: ["public", "cab", "rental"],
      default: "public"
    },
    accommodationType: {
      type: String,
      enum: ["hostel", "hotel", "resort"],
      default: "hotel"
    },
    numberOfTravelers: {
      type: Number,
      default: 1,
      min: 1
    },
    aiGenerated: {
    type: Boolean,
    default: false,
},

plannerVersion: {
    type: String,
    default: "v2",
},

tripSummary: {
    totalDays: {
        type: Number,
        default: 0,
    },

    attractionsCovered: {
        type: Number,
        default: 0,
    },

    totalEstimatedCost: {
        type: Number,
        default: 0,
    },

    tripType: {
        type: String,
        default: "",
    },
},

aiScore: {
    type: Number,
    default: 0,
},
  },
  
  {
    timestamps: true
  }
);

const Trip =
  mongoose.models.Trip ||
  mongoose.model(
    "Trip",
    tripSchema
  );

export default Trip;