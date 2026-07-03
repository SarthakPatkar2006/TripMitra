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

    popularity: popularity(place),

    estimated_duration: estimateDuration(
        place
    ),

    average_cost: estimateCost(
        place,
        tripType
    ),

    rating: estimateRating(place),

    category:
        getMostSpecificCategory(place),

    latitude: place.latitude,

    longitude: place.longitude,

    formatted: place.formatted,

    categories: place.categories,

    has_wiki_link:
        !!(
            place.wikipedia ||
            place.wikidata
        ),

    wikipedia:
        place.wikipedia ||

        null,

    wikidata:
        place.wikidata ||

        null,

    image:
        place.image ||

        null,

    description:
        buildDescription(place),

    best_time:
        getBestTime(place),

    visit_type:
        getVisitType(place),

    ai_reason:
        getRecommendationReason(
            place,
            tripType
        )
};
    })
    .sort(
      (a, b) =>
        b.score - a.score
    );
}
function buildDescription(place) {

    return (
        place.formatted ||

        "A recommended attraction."
    );

}
export {
  getMostSpecificCategory,
};

function getBestTime(place) {

    const text = (
        place.name +

        " " +

        (place.categories || []).join(" ")
    ).toLowerCase();

    if (
        text.includes("fort") ||

        text.includes("hill")
    )
        return "Morning";

    if (
        text.includes("museum")
    )
        return "Afternoon";

    if (
        text.includes("temple") ||

        text.includes("church") ||

        text.includes("mosque")
    )
        return "Evening";

    if (
        text.includes("beach")
    )
        return "Sunset";

    return "Anytime";

}
function getVisitType(place) {

    if (
        place.estimated_duration >= 120
    )
        return "Major Attraction";

    if (
        place.estimated_duration >= 60
    )
        return "Popular Stop";

    return "Quick Visit";

}
function getRecommendationReason(
    place,
    tripType
) {

    if (
        tripType === "historical"
    ) {

        if (
            place.category?.includes(
                "fort"
            )
        )
            return "Recommended because it is one of the most important forts.";

        if (
            place.category?.includes(
                "museum"
            )
        )
            return "Recommended for understanding local history.";

    }

    if (
        tripType === "nature"
    )
        return "Recommended for scenic beauty.";

    if (
        tripType === "food"
    )
        return "Popular among local visitors.";

    return "Recommended by TripMitra AI.";

}