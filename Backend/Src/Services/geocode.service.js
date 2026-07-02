import axios from "axios";

export async function resolveDestination(destination) {
  try {
    const { data } = await axios.get(
      "https://nominatim.openstreetmap.org/search",
      {
        params: {
          q: destination,
          format: "jsonv2",
          limit: 1,
          addressdetails: 1,
        },
        headers: {
          "User-Agent": "TripMitra/1.0",
        },
      }
    );

    if (!data.length) {
      throw new Error("Destination not found");
    }

    const place = data[0];

    console.log("Nominatim Match:", place.display_name);

    return {
      latitude: Number(place.lat),
      longitude: Number(place.lon),

      city:
        place.address?.city ||
        place.address?.town ||
        place.address?.village ||
        destination,

      country:
        place.address?.country || "",

      formatted:
        place.display_name,

      result_type:
        place.type,

      properties:
        place,
    };

  } catch (err) {

    console.error(
      "Geocode Error:",
      err.response?.data || err.message
    );

    throw new Error(
      "Unable to resolve destination."
    );

  }
}