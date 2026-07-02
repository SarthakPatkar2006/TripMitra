import { TRIP_TYPE_KEYWORDS } from "../Utils/plannerKeywords.js";

const CATEGORY_FILTERS = {
  historical: {
    keep: [
      "fort",
      "castle",
      "museum",
      "heritage",
      "historic",
      "archaeological",
      "monument",
      "palace",
      "memorial",
      "temple",
      "gate",
      "ruins"
    ],
    reject: [
      "artwork",
      "statue",
      "fountain",
      "mural",
      "cemetery",
      "graveyard",
      "tower",
      "aircraft",
      "viewpoint"
    ]
  },

  nature: {
    keep: [
      "park",
      "forest",
      "lake",
      "river",
      "waterfall",
      "garden",
      "mountain",
      "peak",
      "nature_reserve",
      "national_park"
    ],
    reject: [
      "museum",
      "artwork",
      "statue"
    ]
  },

  food: {
    keep: [
      "restaurant",
      "cafe",
      "bakery",
      "fast_food",
      "food_court",
      "street_food"
    ],
    reject: [
      "museum",
      "fort",
      "park"
    ]
  },

  beach: {
    keep: [
      "beach",
      "coast",
      "bay",
      "island"
    ],
    reject: [
      "museum",
      "cemetery",
      "artwork"
    ]
  },

  religious: {
    keep: [
      "temple",
      "church",
      "mosque",
      "monastery",
      "shrine",
      "place_of_worship"
    ],
    reject: [
      "restaurant",
      "artwork"
    ]
  },

  adventure: {
    keep: [
      "trek",
      "trail",
      "camp",
      "cave",
      "climbing",
      "rafting",
      "waterfall",
      "peak"
    ],
    reject: [
      "museum",
      "cemetery"
    ]
  }
};

function matches(text, words) {
  return words.some(word => text.includes(word));
}

export function filterPlaces(places, tripType) {

  const config = CATEGORY_FILTERS[tripType];

  if (!config) return places;

  const keywords = TRIP_TYPE_KEYWORDS[tripType] || [];

  return places.filter(place => {

    const searchable = [

      place.name,

      place.formatted,

      ...(place.categories || [])

    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();

    if (matches(searchable, config.reject))
      return false;

    if (matches(searchable, config.keep))
      return true;

    if (matches(searchable, keywords))
      return true;

    return false;

  });

}