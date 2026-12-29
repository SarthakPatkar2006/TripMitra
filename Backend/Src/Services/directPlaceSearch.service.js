import axios from "axios";
import { TRIP_TYPE_CATEGORIES } from "../Utils/plannerCategories.js";
import { fetchFoursquarePlaces } from "./foursquare.service.js";

// Search providers directly. No cache or encyclopedia requests are made here.
export async function searchTripPlaces({ latitude, longitude, tripType, radius }) {
  const categories = [...new Set(TRIP_TYPE_CATEGORIES[tripType] || ["tourism.attraction"])];
  const broadCategories = categories.filter((category) =>
    !categories.some((parent) => category.startsWith(parent + ".")));
  let places = [];
  if (process.env.GEOAPIFY_API_KEY) {
    try {
      const { data } = await axios.get("https://api.geoapify.com/v2/places", {
        params: {
          categories: broadCategories.join(","),
          filter: `circle:${longitude},${latitude},${radius}`,
          bias: `proximity:${longitude},${latitude}`,
          limit: 100,
          apiKey: process.env.GEOAPIFY_API_KEY,
        },
        timeout: 8000,
      });
      places = (data.features || []).map((feature) => {
        const p = feature.properties || {};
        return { place_id: p.place_id, name: p.name, formatted: p.formatted,
          latitude: p.lat ?? feature.geometry?.coordinates?.[1],
          longitude: p.lon ?? feature.geometry?.coordinates?.[0],
          categories: p.categories || [],
          rawProperties: { access: p.datasource?.raw?.access, opening_hours: p.datasource?.raw?.opening_hours } };
      });
    } catch (error) {
      console.warn("Geoapify place search failed", error.response?.status || error.code || "request error");
    }
  }
  places = places.filter((p) => p.name && p.latitude != null && p.longitude != null);
  if (!places.length && process.env.FOURSQUARE_API_KEY) {
    const fallback = await fetchFoursquarePlaces({ latitude, longitude, tripType, radius, limit: 50 });
    places = fallback.map((p) => ({
      place_id: p.fsq_place_id || p.fsq_id,
      name: p.name,
      formatted: p.location?.formatted_address || p.location?.address || "",
      latitude: p.geocodes?.main?.latitude ?? p.latitude,
      longitude: p.geocodes?.main?.longitude ?? p.longitude,
      categories: (p.categories || []).map((category) => category.name).filter(Boolean),
    }));
  }
  const unique = new Map();
  for (const place of places) {
    if (!place.name || place.latitude == null || place.longitude == null ||
      !Number.isFinite(Number(place.latitude)) || !Number.isFinite(Number(place.longitude)) ||
      Math.abs(Number(place.latitude)) > 90 || Math.abs(Number(place.longitude)) > 180) continue;
    const key = `${place.name.trim().toLowerCase()}|${Number(place.latitude).toFixed(3)}|${Number(place.longitude).toFixed(3)}`;
    if (!unique.has(key)) unique.set(key, place);
  }
  return [...unique.values()];
}
