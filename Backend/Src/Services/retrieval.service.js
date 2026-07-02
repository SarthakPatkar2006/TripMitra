import axios from "axios";
import dotenv from "dotenv";
import {
  TRIP_TYPE_CATEGORIES,
  LANDMARK_CATEGORIES,
  LANDMARK_BOOST_TRIP_TYPES,
} from "../Utils/plannerCategories.js";

dotenv.config();

const API_KEY = process.env.GEOAPIFY_API_KEY;
const BASE_URL = "https://api.geoapify.com/v2/places";

const PAGE_LIMIT = 20;
const MAX_OFFSET = 40;

function normalizePlace(feature) {
  const p = feature.properties || {};

  return {
    place_id:
      p.place_id ||
      p.datasource?.raw_id ||
      null,

    name: p.name || "Unknown",

    formatted: p.formatted || "",

    latitude:
      p.lat ??
      feature.geometry?.coordinates?.[1],

    longitude:
      p.lon ??
      feature.geometry?.coordinates?.[0],

    categories: p.categories || [],

    wikidata: p.wikidata || null,

    wikipedia: p.wikipedia || null,

    datasource: p.datasource,

    raw: feature,

    geometry: feature.geometry,
  };
}

async function fetchCategory(
  category,
  latitude,
  longitude,
  radius
) {
  const requests = [];

  for (
    let offset = 0;
    offset <= MAX_OFFSET;
    offset += PAGE_LIMIT
  ) {
    requests.push(
      axios.get(BASE_URL, {
        params: {
          categories: category,
          filter: `circle:${longitude},${latitude},${radius}`,
          limit: PAGE_LIMIT,
          offset,
          apiKey: API_KEY,
        },
      })
    );
  }

  const responses =
    await Promise.allSettled(requests);

  const places = [];

  responses.forEach((response) => {
    if (response.status !== "fulfilled") return;

    const features =
      response.value.data.features || [];

    features.forEach((feature) => {
      const prop =
        feature.properties || {};

      if (!prop.name) return;

      places.push(normalizePlace(feature));
    });
  });

  return places;
}

export async function fetchCandidatePlaces({
  latitude,
  longitude,
  tripType,
  radius = 20000,
}) {
  const categories =
    TRIP_TYPE_CATEGORIES[tripType] || [];

  const finalCategories = [...categories];

  if (
    LANDMARK_BOOST_TRIP_TYPES.has(
      tripType
    )
  ) {
    finalCategories.push(
      ...LANDMARK_CATEGORIES
    );
  }

  const uniqueCategories = [
    ...new Set(finalCategories),
  ];

  const results =
    await Promise.allSettled(
      uniqueCategories.map((category) =>
        fetchCategory(
          category,
          latitude,
          longitude,
          radius
        )
      )
    );

  const unique = new Map();

  results.forEach((response) => {
    if (
      response.status !== "fulfilled"
    )
      return;

    response.value.forEach((place) => {
      const key =
        place.place_id ||
        `${place.name.toLowerCase()}_${Math.round(
          place.latitude * 1000
        )}_${Math.round(
          place.longitude * 1000
        )}`;

      if (!unique.has(key)) {
        unique.set(key, place);
      }
    });
  });

  const places = [...unique.values()];

  places.sort((a, b) => {
    const aw =
      (a.wikipedia ? 1 : 0) +
      (a.wikidata ? 1 : 0);

    const bw =
      (b.wikipedia ? 1 : 0) +
      (b.wikidata ? 1 : 0);

    return bw - aw;
  });

  console.log("\n========================================");
console.log(`Trip Type: ${tripType}`);
console.log(`Total Retrieved: ${places.length}`);
console.log("========================================\n");

places.forEach((place, index) => {
  console.log(`${index + 1}. ${place.name}`);

  console.log("Categories:", place.categories);

  console.log(
    "Wikipedia:",
    place.wikipedia ? "YES" : "NO"
  );

  console.log(
    "Wikidata:",
    place.wikidata ? "YES" : "NO"
  );

  console.log("-----------------------------");
});

return places;
  return places;
}