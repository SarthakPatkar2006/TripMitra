import mongoose from "mongoose";

const placeSchema = new mongoose.Schema({
  slug: { type: String, required: true, unique: true, trim: true, lowercase: true },
  name: { type: String, required: true, trim: true },
  area: { type: String, required: true, trim: true },
  tier: { type: String, enum: ["primary", "backup"], default: "primary", index: true },
  category: { type: String, required: true, trim: true },
  isHiddenGem: { type: Boolean, required: true },
  lat: { type: Number, required: true },
  lng: { type: Number, required: true },
  visitMinutes: { type: Number, required: true, min: 15 },
  entryFeePaise: { type: Number, required: true, min: 0 },
  openTime: { type: String, required: true },
  closeTime: { type: String, required: true },
  closedDays: { type: [String], default: [] },
  lastVerified: { type: Date, required: true },
}, { timestamps: true });

export default mongoose.models.Place || mongoose.model("Place", placeSchema);
