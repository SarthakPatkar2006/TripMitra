import mongoose from "mongoose";

const itinerarySchema =
  new mongoose.Schema(
    {
      tripId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Trip",
        required: true
      },

      dayNumber: {
        type: Number,
        required: true
      },

      date: {
        type: Date,
        required: true
      },

      notes: {
        type: String,
        default: ""
      },
      summary: {
    type: String,
    default: "",
},
      startLocation: {
        address: { type: String, default: "" },
        latitude: { type: Number, min: -90, max: 90 },
        longitude: { type: Number, min: -180, max: 180 },
      },
      routeGeometry: { type: mongoose.Schema.Types.Mixed, default: null },
      distanceKm: { type: Number, default: 0, min: 0 },
      travelMinutes: { type: Number, default: 0, min: 0 },
      routeProvider: { type: String, default: "unknown" },
      routeAlgorithm: { type: String, default: "nearest_neighbor_2opt" },
    },
    {
      timestamps: true
    }
  );

export default mongoose.model(
  "Itinerary",
  itinerarySchema
);
