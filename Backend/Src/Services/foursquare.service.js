import axios from "axios";

const BASE_URL = "https://places-api.foursquare.com/places/search";

const SEARCH_MAPPING = {
  historical: "tourist attraction",
  adventure: "adventure",
  nature: "park",
  beach: "beach",
  wildlife: "zoo",
  religious: "temple",
  food: "restaurant",
  romantic: "tourist attraction",
  family: "tourist attraction",
  luxury: "tourist attraction",
  solo: "tourist attraction",
};

export async function fetchFoursquarePlaces({
  latitude,
  longitude,
  radius = 20000,
  tripType,
  limit = 30,
}) {
  try {
    const query =
      SEARCH_MAPPING[tripType] || "tourist attraction";

    console.log("\n========== FOURSQUARE REQUEST ==========");
    console.log("Trip Type :", tripType);
    console.log("Query     :", query);
    console.log("Location  :", latitude, longitude);
    console.log("Radius    :", radius);
    console.log("========================================\n");

    const response = await axios.get(BASE_URL, {
      timeout: 8000,
      headers: {
        Authorization: `Bearer ${process.env.FOURSQUARE_API_KEY}`,
        "X-Places-Api-Version": "2025-06-17",
        Accept: "application/json",
      },
      params: {
        ll: `${latitude},${longitude}`,
        radius,
        limit,
        query,
      },
    });

    const results = response.data.results || [];

    console.log("\n========== FOURSQUARE RESPONSE ==========");
    console.log("Results Found :", results.length);

    if (results.length > 0) {
      console.log("First Place:");
      console.log(JSON.stringify(results[0], null, 2));
    } else {
      console.log("No places returned.");
    }

    console.log("=========================================\n");

    return results;
  } catch (error) {
    console.error("\n========== FOURSQUARE ERROR ==========");
    console.error("Status :", error.response?.status);
    console.error("Message:", error.response?.data || error.message);
    console.error("======================================\n");

    return [];
  }
}