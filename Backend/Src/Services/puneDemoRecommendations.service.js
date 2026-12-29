import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const serviceDirectory = path.dirname(fileURLToPath(import.meta.url));
const catalogPath = path.resolve(serviceDirectory, "../../data/pune_places.json");
const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
const bySlug = new Map(catalog.map((place) => [place.slug, place]));

// The pools use places with coordinates already curated in the repository.
// Places can fit more than one travel style (for example, a hill is both
// nature and adventure). The mixed pool is deliberately spread across styles.
const pools = {
  historical: ["shaniwar-wada", "aga-khan-palace", "lal-mahal", "pataleshwar-caves", "raja-dinkar-kelkar-museum", "shinde-chhatri", "mahathma-phule-museum", "tribal-museum", "national-war-memorial", "darshan-museum"],
  adventure: ["sinhagad-fort", "rajgad-fort", "torna-fort", "vetal-tekdi", "taljai-hills", "pashan-lake", "khadakwasla-dam", "mulshi-lake", "panshet-dam"],
  nature: ["empress-botanical-garden", "oshin-garden", "pu-la-deshpande-garden", "pashan-lake", "vetal-tekdi", "taljai-hills", "bund-garden", "khadakwasla-dam", "mulshi-lake", "panshet-dam"],
  beach: [],
  religious: ["dagdusheth-ganpati", "pataleshwar-caves", "parvati-hill", "chaturshringi-temple", "iskcon-nvcc", "ramdara-temple"],
  food: ["fc-road", "jm-road", "koregaon-park", "viman-nagar", "sinhagad-road-cafes", "camp-food-street"],
  wildlife: ["katraj-zoo"],
  romantic: ["oshin-garden", "parvati-hill", "pashan-lake", "bund-garden", "saras-baug", "empress-botanical-garden", "koregaon-park", "fc-road", "khadakwasla-dam", "mulshi-lake"],
  family: ["katraj-zoo", "aga-khan-palace", "raja-dinkar-kelkar-museum", "saras-baug", "pu-la-deshpande-garden", "empress-botanical-garden", "sambhaji-park", "tribal-museum", "dagdusheth-ganpati", "bund-garden"],
  luxury: [],
  solo: ["raja-dinkar-kelkar-museum", "mahathma-phule-museum", "tribal-museum", "darshan-museum", "blades-of-glory", "pataleshwar-caves", "vetal-tekdi", "oshin-garden", "fc-road", "sambhaji-park"],
  // Mix means the complete curated catalog, not a ten-place sample.
  mix: catalog.map((place) => place.slug),
};

const cleanCategory = (value) => String(value || "attraction").replace(/[_-]/g, " ");

export function getPuneDemoRecommendations(tripType) {
  const slugs = pools[tripType] || pools.mix;
  return slugs.flatMap((slug, index) => {
    const place = bySlug.get(slug);
    if (!place || !Number.isFinite(Number(place.lat)) || !Number.isFinite(Number(place.lng))) return [];
    return [{
      place_id: `tripmitra-pune-${place.slug}`,
      name: place.name,
      formatted: `${place.name}, ${place.area}, Pune, Maharashtra, India`,
      latitude: Number(place.lat),
      longitude: Number(place.lng),
      category: cleanCategory(place.category),
      categories: [cleanCategory(place.category), "tourism attraction"],
      estimated_duration: Number(place.visitMinutes) || 60,
      score: 80 - index,
      sourceLabel: "Pune demo pick",
      recommendationReasons: ["Curated Pune demo place", tripType === "mix" ? "Part of the mixed Pune shortlist" : `Fits the ${tripType} trip style`],
    }];
  });
}

export function isPuneDestination(destination) {
  return /(?:^|[\s,])pune(?:[\s,]|$)/i.test(String(destination || ""));
}
