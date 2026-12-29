import dotenv from "dotenv";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";
import Place from "../Src/Models/Place.js";

dotenv.config();
const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const places = JSON.parse(fs.readFileSync(path.join(backendRoot, "data", "pune_places.json"), "utf8"));
if (!process.env.MONGO_URL) throw new Error("MONGO_URL is required");
await mongoose.connect(process.env.MONGO_URL);
await Place.bulkWrite(places.map((place) => ({ updateOne: { filter: { slug: place.slug }, update: { $set: place }, upsert: true } })));
console.log(`Seeded ${places.length} Pune places.`);
await mongoose.disconnect();
