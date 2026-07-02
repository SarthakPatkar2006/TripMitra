import { TRIP_TYPE_KEYWORDS } from "../Utils/plannerKeywords.js";
import { VISIT_DURATION } from "../Utils/plannerConstants.js";

const CATEGORY_WEIGHTS = {
  historical: 35,
  nature: 35,
  religious: 35,
  food: 30,
  adventure: 30,
  beach: 30,
  wildlife: 30,
  family: 25,
  romantic: 25,
  luxury: 20,
  solo: 20,
};

function containsKeyword(place, keywords) {
  const text = [
    place.name,
    place.formatted,
    ...(place.categories || []),
  ]
    .join(" ")
    .toLowerCase();

  return keywords.some((k) =>
    text.includes(k.toLowerCase())
  );
}

function getMostSpecificCategory(place) {
  const categories = place.categories || [];

  return (
    categories
      .sort(
        (a, b) =>
          b.split(".").length -
          a.split(".").length
      )[0] || "tourism.attraction"
  );
}

function estimateDuration(place) {
  const category =
    getMostSpecificCategory(place);

  for (const key of Object.keys(VISIT_DURATION)) {
    if (category.includes(key))
      return VISIT_DURATION[key];
  }

  return 60;
}

function estimateCost(place, tripType) {

  if (
    place.categories?.some(c =>
      c.includes("museum")
    )
  )
    return 200;

  if (
    place.categories?.some(c =>
      c.includes("national_park")
    )
  )
    return 300;

  if (
    place.categories?.some(c =>
      c.includes("restaurant")
    )
  )
    return tripType === "luxury"
      ? 1500
      : 500;

  if (
    place.categories?.some(c =>
      c.includes("beach")
    )
  )
    return 0;

  return 100;
}

function estimateRating(place) {

  let rating = 3.8;

  if (place.wikipedia)
    rating += 0.4;

  if (place.wikidata)
    rating += 0.3;

  if (
    place.categories?.some(c =>
      c.startsWith("tourism")
    )
  )
    rating += 0.2;

  return Math.min(
    5,
    Number(rating.toFixed(1))
  );
}

function popularity(place) {

  let score = 0;

  if (place.wikipedia)
    score += 25;

  if (place.wikidata)
    score += 20;

  if (
    place.categories?.some(c =>
      c.startsWith("tourism")
    )
  )
    score += 15;

  if (
    place.categories?.some(c =>
      c.includes("heritage")
    )
  )
    score += 15;

  return score;
}

export function rankPlaces(
  places,
  tripType,
  budget
) {

  const keywords =
    TRIP_TYPE_KEYWORDS[tripType] || [];

  return places
    .map(place => {

      let score =
        CATEGORY_WEIGHTS[tripType] || 20;

      if (
        containsKeyword(
          place,
          keywords
        )
      )
        score += 25;

      score += popularity(place);

      if (
        budget < 5000 &&
        estimateCost(place, tripType) <= 300
      )
        score += 10;

      return {

        ...place,

        score,

        popularity:
          popularity(place),

        estimated_duration:
          estimateDuration(place),

        average_cost:
          estimateCost(
            place,
            tripType
          ),

        rating:
          estimateRating(place),

        category:
          getMostSpecificCategory(
            place
          ),

        latitude:
          place.latitude,

        longitude:
          place.longitude,

        has_wiki_link:
          !!(
            place.wikipedia ||
            place.wikidata
          ),

      };

    })
    .sort(
      (a, b) =>
        b.score - a.score
    );
}

export {
  getMostSpecificCategory,
};