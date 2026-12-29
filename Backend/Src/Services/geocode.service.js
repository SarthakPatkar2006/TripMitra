import axios from "axios";

export async function resolveGeoapifyAddress(address) {
  const text = String(address || "").trim();
  const apiKey = process.env.GEOAPIFY_API_KEY;
  if (!text) throw new Error("Enter a starting address.");
  if (!apiKey) {
    const error = new Error("Geoapify address search is not configured. Add GEOAPIFY_API_KEY to Backend/.env.");
    error.statusCode = 503;
    throw error;
  }
  try {
    const { data } = await axios.get("https://api.geoapify.com/v1/geocode/search", {
      params: { text, format: "json", limit: 1, apiKey },
      timeout: 10000,
    });
    const result = data?.results?.[0];
    if (!result || !Number.isFinite(Number(result.lat)) || !Number.isFinite(Number(result.lon))) {
      const error = new Error("Geoapify could not find that starting address. Try a more specific address.");
      error.statusCode = 400;
      throw error;
    }
    return {
      latitude: Number(result.lat),
      longitude: Number(result.lon),
      formatted: result.formatted || text,
      result_type: result.result_type || "",
      city: result.city || result.town || result.village || result.county || "",
      country: result.country || "",
      provider: "Geoapify",
    };
  } catch (error) {
    if (error.statusCode) throw error;
    const failure = new Error("Could not resolve the starting address with Geoapify. Try again or enter a more specific address.");
    failure.statusCode = error.response ? 502 : 503;
    throw failure;
  }
}

export async function resolveDestination(destination) {
  return resolveGeoapifyAddress(destination);
}
