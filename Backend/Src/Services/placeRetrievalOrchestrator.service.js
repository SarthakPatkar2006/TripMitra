import {
  fetchCandidatePlaces,
} from "./retrieval.service.js";

import {
  getCachedPlaces,
  setCachedPlaces,
} from "./placeCache.service.js";

import { fetchFoursquarePlaces } from "./foursquare.service.js";
/*
 * =========================================================
 * TripMitra Place Retrieval Orchestrator
 * =========================================================
 *
 * Production retrieval architecture:
 *
 * Redis Cache
 *      ↓ MISS
 * Foursquare
 *      ↓
 * Enough Places?
 *      ↓
 * YES ------------------> Normalize
 *
 * NO
 *      ↓
 * Geoapify
 *      ↓
 * Normalize
 *      ↓
 * Deduplicate
 *      ↓
 * Redis Cache SET
 *      ↓
 * Return candidate pool
 *
 * Important:
 * - Foursquare is the primary POI retrieval provider
 * - Geoapify is used as a fallback when Foursquare returns
 *   too few results or fails
 * - Ranking/filtering remains downstream
 */


/*
 * =========================================================
 * Helpers
 * =========================================================
 */

function normalizeString(value) {
  return typeof value === "string"
    ? value.trim()
    : "";
}


function normalizeNumber(value) {
  const parsed =
    Number(value);

  return Number.isFinite(parsed)
    ? parsed
    : null;
}


function normalizeStringArray(value) {
  if (!Array.isArray(value)) {
    return [];
  }

  return [
    ...new Set(
      value
        .filter(
          (item) =>
            typeof item === "string"
        )
        .map(
          (item) =>
            item.trim()
        )
        .filter(Boolean)
    ),
  ];
}


/*
 * Some old/provider-specific payloads may contain
 * name values that are not strings.
 *
 * We intentionally reject malformed names instead
 * of converting objects into "[object Object]".
 */
function getSafePlaceName(place) {
  if (
    typeof place?.name === "string" &&
    place.name.trim()
  ) {
    return place.name.trim();
  }

  return "";
}


/*
 * =========================================================
 * Geoapify Normalization
 * =========================================================
 *
 * retrieval.service.js already normalizes Geoapify records,
 * but the orchestrator creates one stable internal contract.
 *
 * This protects downstream:
 * - deduplicate.service.js
 * - plannerFilter.service.js
 * - ranking.service.js
 * - Python optimizer
 * - recommendation pagination
 */
function normalizeGeoapifyPlace(
  place,
  tripType
) {
  if (
    !place ||
    typeof place !== "object"
  ) {
    return null;
  }


  const name =
    getSafePlaceName(place);


  if (!name) {
    return null;
  }


  const latitude =
    normalizeNumber(
      place.latitude ??
      place.lat ??
      place.geometry
        ?.coordinates?.[1]
    );


  const longitude =
    normalizeNumber(
      place.longitude ??
      place.lon ??
      place.geometry
        ?.coordinates?.[0]
    );


  if (
    latitude === null ||
    longitude === null
  ) {
    return null;
  }


  /*
   * Geographic sanity checks.
   */
  if (
    latitude < -90 ||
    latitude > 90 ||
    longitude < -180 ||
    longitude > 180
  ) {
    return null;
  }


  const categories =
    normalizeStringArray(
      place.categories
    );


  const category =
    normalizeString(
      place.category
    ) ||
    categories[0] ||
    normalizeString(
      tripType
    ) ||
    "attraction";


  const formatted =
    normalizeString(
      place.formatted
    ) ||
    normalizeString(
      place.address
    );


  const rating =
    normalizeNumber(
      place.rating
    );


  const averageCost =
    normalizeNumber(
      place.average_cost ??
      place.averageCost ??
      place.estimatedCost
    );


  const estimatedDuration =
    normalizeNumber(
      place.estimated_duration ??
      place.estimatedDuration
    );


  const popularity =
    normalizeNumber(
      place.popularity
    );


  const score =
    normalizeNumber(
      place.score
    );


  const placeId =
    normalizeString(
      place.place_id
    ) ||
    normalizeString(
      place.placeId
    ) ||
    null;


  return {
    /*
     * Stable identity
     */
    place_id:
      placeId,

    /*
     * Core POI fields
     */
    name,

    formatted,

    address:
      formatted,

    latitude,

    longitude,

    /*
     * Category contract
     */
    category,

    categories,

    tripType:
      normalizeString(
        tripType
      ) || null,

    /*
     * Optional quality metadata
     */
    rating:
      rating !== null
        ? rating
        : 0,

    average_cost:
      averageCost !== null
        ? averageCost
        : 0,

    estimated_duration:
      estimatedDuration !== null
        ? estimatedDuration
        : 60,

    popularity:
      popularity !== null
        ? popularity
        : 0,

    score:
      score !== null
        ? score
        : 0,

    /*
     * Knowledge metadata
     */
    wikidata:
      normalizeString(
        place.wikidata
      ) || null,

    wikipedia:
      normalizeString(
        place.wikipedia
      ) || null,

    has_wiki_link:
      Boolean(
        place.has_wiki_link ||
        place.wikipedia ||
        place.wikidata
      ),

    /*
     * Contact metadata
     */
    website:
      normalizeString(
        place.website
      ) || null,

    phone:
      normalizeString(
        place.phone
      ) || null,

    opening_hours:
      place.opening_hours ??
      null,

    /*
     * Provider metadata
     */
    source:
      "Geoapify",

    provider:
      "geoapify",

    /*
     * Preserve geometry because some future
     * route-engine logic may use it.
     */
    geometry:
      place.geometry ??
      null,

    /*
     * Preserve datasource metadata only when
     * already returned by retrieval.service.js.
     */
    datasource:
      place.datasource ??
      null,
  };
}


/*
 * =========================================================
 * Foursquare Normalization
 * =========================================================
 *
 * Maps Foursquare Places API records into the same stable
 * internal contract produced by normalizeGeoapifyPlace().
 *
 * This protects downstream:
 * - deduplicate.service.js
 * - plannerFilter.service.js
 * - ranking.service.js
 * - Python optimizer
 * - recommendation pagination
 */
function normalizeFoursquarePlace(
  place,
  tripType
) {
  if (
    !place ||
    typeof place !== "object"
  ) {
    return null;
  }


  const name =
    getSafePlaceName(place);


  if (!name) {
    return null;
  }


 const latitude =
  normalizeNumber(
    place.latitude ??
    place.geocodes?.main?.latitude
  );

const longitude =
  normalizeNumber(
    place.longitude ??
    place.geocodes?.main?.longitude
  );


  if (
    latitude === null ||
    longitude === null
  ) {
    return null;
  }


  /*
   * Geographic sanity checks.
   */
  if (
    latitude < -90 ||
    latitude > 90 ||
    longitude < -180 ||
    longitude > 180
  ) {
    return null;
  }


  const categories =
    normalizeStringArray(
      Array.isArray(place.categories)
        ? place.categories.map(
            (c) => c?.name
          )
        : []
    );


  const category =
    categories[0] ||
    normalizeString(
      tripType
    ) ||
    "attraction";


  const formatted =
    normalizeString(
      place.location
        ?.formatted_address
    );


  const rating =
    normalizeNumber(
      place.rating
    );


  const placeId =
    normalizeString(
      place.fsq_place_id
    ) ||
    normalizeString(
      place.fsq_id
    ) ||
    null;


  return {
    /*
     * Stable identity
     */
    place_id:
      placeId,

    /*
     * Core POI fields
     */
    name,

    formatted,

    address:
      formatted,

    latitude,

    longitude,

    /*
     * Category contract
     */
    category,

    categories,

    tripType:
      normalizeString(
        tripType
      ) || null,

    /*
     * Optional quality metadata
     *
     * Foursquare doesn't return these fields directly,
     * so default to neutral values for downstream ranking.
     */
    rating:
      rating !== null
        ? rating
        : 0,

    average_cost:
      0,

    estimated_duration:
      60,

    popularity:
      0,

    score:
      0,

    /*
     * Knowledge metadata
     *
     * Not provided by Foursquare.
     */
    wikidata:
      null,

    wikipedia:
      null,

    has_wiki_link:
      false,

    /*
     * Contact metadata
     */
    website:
      normalizeString(
        place.website
      ) || null,

    phone:
      normalizeString(
        place.tel
      ) || null,

    opening_hours:
      place.hours ??
      null,

    /*
     * Provider metadata
     */
    source:
      "Foursquare",

    provider:
      "foursquare",

    /*
     * Preserve geometry-equivalent data for any future
     * route-engine logic.
     */
    geometry: {
  coordinates: [
    place.longitude ??
      place.geocodes?.main?.longitude,

    place.latitude ??
      place.geocodes?.main?.latitude,
  ],
},

    /*
     * Foursquare payloads don't carry a datasource field.
     */
    datasource:
      null,
  };
}


/*
 * =========================================================
 * Deduplication Helpers
 * =========================================================
 */

function normalizeNameForKey(
  value
) {
  return String(
    value || ""
  )
    .toLowerCase()
    .trim()
    .replace(
      /\s+/g,
      " "
    )
    .replace(
      /[^\p{L}\p{N}\s]/gu,
      ""
    );
}


function buildCoordinateKey(
  place
) {
  const latitude =
    Number(
      place.latitude
    );

  const longitude =
    Number(
      place.longitude
    );


  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude)
  ) {
    return null;
  }


  return [
    latitude.toFixed(5),
    longitude.toFixed(5),
  ].join(":");
}


function buildNameCoordinateKey(
  place
) {
  const normalizedName =
    normalizeNameForKey(
      place.name
    );


  const latitude =
    Number(
      place.latitude
    );

  const longitude =
    Number(
      place.longitude
    );


  if (
    !normalizedName ||
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude)
  ) {
    return null;
  }


  /*
   * 4 decimal places ≈ 11 meters latitude precision.
   *
   * This catches duplicate provider records without
   * collapsing distinct POIs too aggressively.
   */
  return [
    normalizedName,
    latitude.toFixed(4),
    longitude.toFixed(4),
  ].join("|");
}


function getPlaceQualityScore(
  place
) {
  let score = 0;


  if (
    place.place_id
  ) {
    score += 3;
  }


  if (
    place.wikipedia
  ) {
    score += 4;
  }


  if (
    place.wikidata
  ) {
    score += 3;
  }


  if (
    place.formatted
  ) {
    score += 2;
  }


  if (
    Array.isArray(
      place.categories
    ) &&
    place.categories.length > 0
  ) {
    score += Math.min(
      place.categories.length,
      5
    );
  }


  if (
    place.website
  ) {
    score += 1;
  }


  if (
    place.phone
  ) {
    score += 1;
  }


  if (
    Number(place.rating) > 0
  ) {
    score += 2;
  }


  return score;
}


/*
 * Merge duplicate records instead of blindly
 * discarding the second one.
 *
 * This preserves richer metadata.
 */
function mergeDuplicatePlaces(
  existing,
  incoming
) {
  const existingQuality =
    getPlaceQualityScore(
      existing
    );

  const incomingQuality =
    getPlaceQualityScore(
      incoming
    );


  const primary =
    incomingQuality >
    existingQuality
      ? incoming
      : existing;


  const secondary =
    primary === incoming
      ? existing
      : incoming;


  return {
    ...secondary,
    ...primary,

    place_id:
      primary.place_id ||
      secondary.place_id ||
      null,

    name:
      primary.name ||
      secondary.name,

    formatted:
      primary.formatted ||
      secondary.formatted ||
      "",

    address:
      primary.address ||
      secondary.address ||
      "",

    category:
      primary.category ||
      secondary.category ||
      "attraction",

    categories: [
      ...new Set([
        ...(
          Array.isArray(
            existing.categories
          )
            ? existing.categories
            : []
        ),

        ...(
          Array.isArray(
            incoming.categories
          )
            ? incoming.categories
            : []
        ),
      ]),
    ],

    wikipedia:
      primary.wikipedia ||
      secondary.wikipedia ||
      null,

    wikidata:
      primary.wikidata ||
      secondary.wikidata ||
      null,

    has_wiki_link:
      Boolean(
        existing.has_wiki_link ||
        incoming.has_wiki_link ||
        existing.wikipedia ||
        incoming.wikipedia ||
        existing.wikidata ||
        incoming.wikidata
      ),

    website:
      primary.website ||
      secondary.website ||
      null,

    phone:
      primary.phone ||
      secondary.phone ||
      null,

    opening_hours:
      primary.opening_hours ||
      secondary.opening_hours ||
      null,

    /*
     * Preserve whichever provider contributed the
     * primary (highest quality) record.
     */
    source:
      primary.source,

    provider:
      primary.provider,
  };
}


function deduplicateGeoapifyPlaces(
  places
) {
  const uniqueById =
    new Map();

  const uniqueByNameCoordinates =
    new Map();

  const finalPlaces = [];


  for (
    const place of places
  ) {
    if (
      !place ||
      typeof place !== "object"
    ) {
      continue;
    }


    const placeId =
      normalizeString(
        place.place_id
      );


    const nameCoordinateKey =
      buildNameCoordinateKey(
        place
      );


    /*
     * First preference:
     * stable provider place_id.
     */
    if (
      placeId &&
      uniqueById.has(placeId)
    ) {
      const index =
        uniqueById.get(placeId);


      finalPlaces[index] =
        mergeDuplicatePlaces(
          finalPlaces[index],
          place
        );


      continue;
    }


    /*
     * Second preference:
     * normalized name + coordinates.
     */
    if (
      nameCoordinateKey &&
      uniqueByNameCoordinates.has(
        nameCoordinateKey
      )
    ) {
      const index =
        uniqueByNameCoordinates.get(
          nameCoordinateKey
        );


      finalPlaces[index] =
        mergeDuplicatePlaces(
          finalPlaces[index],
          place
        );


      if (placeId) {
        uniqueById.set(
          placeId,
          index
        );
      }


      continue;
    }


    /*
     * New unique POI.
     */
    const index =
      finalPlaces.length;


    finalPlaces.push(
      place
    );


    if (placeId) {
      uniqueById.set(
        placeId,
        index
      );
    }


    if (
      nameCoordinateKey
    ) {
      uniqueByNameCoordinates.set(
        nameCoordinateKey,
        index
      );
    }
  }


  return finalPlaces;
}


/*
 * =========================================================
 * Main Orchestrator
 * =========================================================
 */

export async function fetchHybridCandidatePlaces({
  latitude,
  longitude,
  tripType,
  radius = 20000,
}) {
  /*
   * -------------------------------------------------------
   * 1. Validate input
   * -------------------------------------------------------
   */
  const normalizedLatitude =
    Number(latitude);

  const normalizedLongitude =
    Number(longitude);


  if (
    !Number.isFinite(
      normalizedLatitude
    ) ||
    !Number.isFinite(
      normalizedLongitude
    )
  ) {
    throw new Error(
      "Valid latitude and longitude are required for place retrieval."
    );
  }


  if (
    normalizedLatitude < -90 ||
    normalizedLatitude > 90 ||
    normalizedLongitude < -180 ||
    normalizedLongitude > 180
  ) {
    throw new Error(
      "Latitude or longitude is outside the valid geographic range."
    );
  }


  const normalizedTripType =
    normalizeString(
      tripType
    )
      .toLowerCase();


  if (!normalizedTripType) {
    throw new Error(
      "tripType is required for place retrieval."
    );
  }


  const normalizedRadius =
    Number.isFinite(
      Number(radius)
    )
      ? Math.max(
          500,
          Math.min(
            Number(radius),
            50000
          )
        )
      : 20000;


  /*
   * -------------------------------------------------------
   * 2. Build Redis cache identity
   * -------------------------------------------------------
   */
  const cacheParams = {
    latitude:
      normalizedLatitude,

    longitude:
      normalizedLongitude,

    tripType:
      normalizedTripType,

    radius:
      normalizedRadius,
  };


  /*
   * -------------------------------------------------------
   * 3. Redis lookup
   * -------------------------------------------------------
   */
  try {
    const cachedResult =
      await getCachedPlaces(
        cacheParams
      );


    if (
      cachedResult &&
      Array.isArray(
        cachedResult.places
      ) &&
      cachedResult.places.length > 0
    ) {
      /*
       * Defensive cache normalization.
       *
       * This protects against old malformed payloads
       * already stored before this orchestrator version.
       *
       * Cached places may already be normalized (they carry
       * a `provider` field); re-run them through the
       * matching normalizer just in case of legacy payloads.
       */
      const normalizedCachedPlaces =
        cachedResult.places
          .map(
            (place) =>
              place?.provider === "foursquare"
                ? normalizeFoursquarePlace(
                    place,
                    normalizedTripType
                  )
                : normalizeGeoapifyPlace(
                    place,
                    normalizedTripType
                  )
          )
          .filter(Boolean);


      const deduplicatedCachedPlaces =
        deduplicateGeoapifyPlaces(
          normalizedCachedPlaces
        );


      if (
        deduplicatedCachedPlaces.length > 0
      ) {
        console.log(
          `Place retrieval: cache HIT -> ${deduplicatedCachedPlaces.length} places`
        );


        return {
          success: true,

          strategy:
            cachedResult.strategy ||
            "cached",

          providersUsed:
            cachedResult.providersUsed || [
              "geoapify",
            ],

          fallbackUsed:
            false,

          places:
            deduplicatedCachedPlaces,

          diagnostics: {
            cacheHit:
              true,

            rawGeoapifyCount:
              null,

            normalizedCount:
              normalizedCachedPlaces.length,

            finalUniqueCount:
              deduplicatedCachedPlaces.length,
          },

          cache: {
            hit: true,

            key:
              cachedResult.cache?.key ||
              null,
          },
        };
      }


      console.warn(
        "Place retrieval: cached payload contained no valid places; fetching fresh data"
      );
    }

  } catch (cacheError) {
    /*
     * Redis failure must never break trip planning.
     */
    console.warn(
      "Place retrieval: Redis GET failed; continuing without cache:",
      cacheError.message
    );
  }


  /*
   * -------------------------------------------------------
   * 4. Foursquare retrieval (primary), Geoapify (fallback)
   * -------------------------------------------------------
   */
  let rawPlaces = [];
  let provider = "foursquare";


  try {
    rawPlaces =
      await fetchFoursquarePlaces({
        latitude:
          normalizedLatitude,

        longitude:
          normalizedLongitude,

        radius:
          normalizedRadius,

        tripType:
          normalizedTripType,
      });


    rawPlaces =
      Array.isArray(rawPlaces)
        ? rawPlaces
        : [];


    if (rawPlaces.length < 5) {
      console.log(
        "Place retrieval: Foursquare returned insufficient results. Falling back to Geoapify..."
      );


      provider = "geoapify";


      const geoapifyResponse =
        await fetchCandidatePlaces({
          latitude:
            normalizedLatitude,

          longitude:
            normalizedLongitude,

          radius:
            normalizedRadius,

          tripType:
            normalizedTripType,
        });


      rawPlaces =
        Array.isArray(geoapifyResponse)
          ? geoapifyResponse
          : [];
    }

  } catch (foursquareError) {
    console.warn(
      "Place retrieval: Foursquare failed. Falling back to Geoapify:",
      foursquareError.response?.data ||
      foursquareError.message
    );


    provider = "geoapify";


    try {
      const geoapifyResponse =
        await fetchCandidatePlaces({
          latitude:
            normalizedLatitude,

          longitude:
            normalizedLongitude,

          radius:
            normalizedRadius,

          tripType:
            normalizedTripType,
        });


      rawPlaces =
        Array.isArray(geoapifyResponse)
          ? geoapifyResponse
          : [];

    } catch (geoapifyError) {
      console.error(
        "Place retrieval: Geoapify fallback also failed:",
        geoapifyError.response?.data ||
        geoapifyError.message
      );


      return {
        success: false,

        strategy:
          "all_providers_failed",

        providersUsed: [
          "foursquare",
          "geoapify",
        ],

        fallbackUsed:
          true,

        places: [],

        diagnostics: {
          cacheHit:
            false,

          rawGeoapifyCount:
            0,

          normalizedCount:
            0,

          finalUniqueCount:
            0,

          error:
            geoapifyError.message,
        },

        cache: {
          hit: false,
        },
      };
    }
  }


  /*
   * -------------------------------------------------------
   * 5. Normalize provider records
   * -------------------------------------------------------
   */
  const normalizedPlaces =
    provider === "foursquare"
      ? rawPlaces
          .map(
            (place) =>
              normalizeFoursquarePlace(
                place,
                normalizedTripType
              )
          )
          .filter(Boolean)
      : rawPlaces
          .map(
            (place) =>
              normalizeGeoapifyPlace(
                place,
                normalizedTripType
              )
          )
          .filter(Boolean);


  /*
   * -------------------------------------------------------
   * 6. Deduplicate
   * -------------------------------------------------------
   */
  const uniquePlaces =
    deduplicateGeoapifyPlaces(
      normalizedPlaces
    );


  console.log(
    `Place retrieval: ${provider} -> raw=${rawPlaces.length}, normalized=${normalizedPlaces.length}, unique=${uniquePlaces.length}`
  );


  /*
   * -------------------------------------------------------
   * 7. Empty result
   * -------------------------------------------------------
   */
  if (
    uniquePlaces.length === 0
  ) {
    return {
      success: false,

      strategy:
        `${provider}_empty`,

      providersUsed: [
        provider,
      ],

      fallbackUsed:
        provider === "geoapify",

      places: [],

      diagnostics: {
        cacheHit:
          false,

        rawGeoapifyCount:
          rawPlaces.length,

        normalizedCount:
          normalizedPlaces.length,

        finalUniqueCount:
          0,
      },

      cache: {
        hit: false,
      },
    };
  }


  /*
   * -------------------------------------------------------
   * 8. Build stable response
   * -------------------------------------------------------
   */
  const result = {
    success: true,

    strategy:
      provider === "foursquare"
        ? "foursquare_primary"
        : "geoapify_fallback",

    providersUsed: [
      provider,
    ],

    fallbackUsed:
      provider === "geoapify",

    places:
      uniquePlaces,

    diagnostics: {
      cacheHit:
        false,

      rawGeoapifyCount:
        rawPlaces.length,

      normalizedCount:
        normalizedPlaces.length,

      finalUniqueCount:
        uniquePlaces.length,
    },

    cache: {
      hit: false,
    },
  };


  /*
   * -------------------------------------------------------
   * 9. Redis SET
   * -------------------------------------------------------
   *
   * Cache failure must not fail the request.
   */
  try {
    await setCachedPlaces(
      cacheParams,
      result
    );


    console.log(
      `Place retrieval: cached ${uniquePlaces.length} ${provider} places`
    );

  } catch (cacheError) {
    console.warn(
      "Place retrieval: Redis SET failed; returning fresh data:",
      cacheError.message
    );
  }


  /*
   * -------------------------------------------------------
   * 10. Return
   * -------------------------------------------------------
   */
  console.log(
    `Place retrieval complete: ${result.strategy} -> ${uniquePlaces.length} places`
  );


  return result;
}