import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const places = JSON.parse(fs.readFileSync(path.join(backendRoot, "data", "pune_places.json"), "utf8"));
const required = ["slug", "name", "area", "category", "isHiddenGem", "lat", "lng", "visitMinutes", "entryFeePaise", "openTime", "closeTime", "closedDays", "lastVerified"];
const days = new Set(["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]);
const time = (value) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? Number(value.slice(0, 2)) * 60 + Number(value.slice(3)) : null;
const errors = [];
const slugs = new Set();

places.forEach((place, index) => {
  const label = `place ${index + 1}`;
  required.forEach((field) => { if (place[field] === undefined || place[field] === null || place[field] === "") errors.push(`${label}: missing ${field}`); });
  if (place.tier !== undefined && !["primary", "backup"].includes(place.tier)) errors.push(`${label}: invalid tier`);
  if (slugs.has(place.slug)) errors.push(`${label}: duplicate slug ${place.slug}`); else slugs.add(place.slug);
  // Pune district / immediate demo region bounds, intentionally broad enough for fort day trips.
  if (!(place.lat >= 18.2 && place.lat <= 18.7 && place.lng >= 73.45 && place.lng <= 74.1)) errors.push(`${label}: coordinates outside Pune demo region`);
  if (!Number.isInteger(place.visitMinutes) || place.visitMinutes < 15) errors.push(`${label}: invalid visitMinutes`);
  if (!Number.isSafeInteger(place.entryFeePaise) || place.entryFeePaise < 0) errors.push(`${label}: invalid entryFeePaise`);
  const open = time(place.openTime); const close = time(place.closeTime);
  if (open === null || close === null || open >= close) errors.push(`${label}: openTime must be before closeTime`);
  if (!Array.isArray(place.closedDays) || place.closedDays.some((day) => !days.has(day))) errors.push(`${label}: invalid closedDays`);
  if (Number.isNaN(Date.parse(place.lastVerified))) errors.push(`${label}: invalid lastVerified`);
});

if (places.length < 40) errors.push(`catalog must contain at least 40 places; found ${places.length}`);
if (errors.length) { console.error(errors.join("\n")); process.exit(1); }
console.log(`Validated ${places.length} Pune places.`);
