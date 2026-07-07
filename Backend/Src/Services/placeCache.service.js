import {
  getRedisClient,
} from "../config/redis.js";


const CACHE_VERSION = "v1";

const DEFAULT_TTL_SECONDS =
  24 * 60 * 60;


/*
 * Normalize trip type for cache key.
 */
function normalizeTripType(tripType) {
  return String(
    tripType || "general"
  )
    .trim()
    .toLowerCase()
    .replace(
      /[^a-z0-9_-]/g,
      "_"
    );
}


/*
 * Round coordinates to 2 decimals.
 *
 * Approx:
 * 0.01 degree latitude ~= 1.1 km
 *
 * This improves cache reuse for
 * nearby requests in same city area.
 */
function normalizeCoordinate(value) {
  const number =
    Number(value);


  if (!Number.isFinite(number)) {
    return "unknown";
  }


  return number.toFixed(2);
}


/*
 * Bucket radius values.
 *
 * Example:
 * 19000
 * 20000
 * 21000
 *
 * become nearby standardized buckets.
 */
function normalizeRadius(radius) {
  const value =
    Number(radius);


  if (!Number.isFinite(value)) {
    return 20000;
  }


  const bucketSize = 5000;


  return Math.max(
    bucketSize,
    Math.round(
      value / bucketSize
    ) * bucketSize
  );
}


/*
 * Build deterministic cache key.
 *
 * Example:
 *
 * tripmitra:places:v1:
 * historical:
 * 18.52:
 * 73.86:
 * 20000
 */
export function buildPlaceCacheKey({
  latitude,
  longitude,
  tripType,
  radius,
}) {
  const normalizedType =
    normalizeTripType(
      tripType
    );


  const normalizedLat =
    normalizeCoordinate(
      latitude
    );


  const normalizedLon =
    normalizeCoordinate(
      longitude
    );


  const normalizedRadius =
    normalizeRadius(
      radius
    );


  return [
    "tripmitra",
    "places",
    CACHE_VERSION,
    normalizedType,
    normalizedLat,
    normalizedLon,
    normalizedRadius,
  ].join(":");
}


/*
 * Remove large provider payloads
 * before Redis storage.
 *
 * Keep only planner-relevant data.
 */
function sanitizePlaceForCache(place) {
  if (!place) {
    return null;
  }


  const {
    raw,
    datasource,
    geometry,
    ...safePlace
  } = place;


  return safePlace;
}


/*
 * Sanitize complete hybrid result.
 */
function sanitizeResultForCache(data) {
  if (!data) {
    return null;
  }


  return {
    ...data,

    /*
     * Never cache raw provider
     * response payloads.
     */
    places:
      Array.isArray(data.places)
        ? data.places
            .map(
              sanitizePlaceForCache
            )
            .filter(Boolean)
        : [],
  };
}


/*
 * Read cached candidate result.
 *
 * Returns:
 * - parsed object on HIT
 * - null on MISS
 * - null if Redis unavailable
 * - null if cache is malformed
 */
export async function getCachedPlaces(
  params
) {
  let client = null;

  let key = null;


  try {
    client =
      await getRedisClient();


    /*
     * Redis unavailable.
     *
     * Continue without cache.
     */
    if (!client) {
      return null;
    }


    key =
      buildPlaceCacheKey(
        params
      );


    const cachedValue =
      await client.get(key);


    /*
     * Cache miss.
     */
    if (!cachedValue) {
      console.log(
        `Place cache MISS: ${key}`
      );

      return null;
    }


    /*
     * Parse cached JSON.
     */
    const parsed =
      JSON.parse(
        cachedValue
      );


    /*
     * Basic shape validation.
     */
    if (
      !parsed ||
      !Array.isArray(
        parsed.places
      )
    ) {
      console.warn(
        `Invalid place cache payload: ${key}`
      );


      /*
       * Delete malformed cache entry.
       */
      await client.del(key);


      return null;
    }


    console.log(
      `Place cache HIT: ${key}`
    );


    return {
      ...parsed,

      cache: {
        hit: true,
        key,
      },
    };

  } catch (error) {
    console.error(
      "Place cache read failed:",
      {
        key,
        message:
          error.message,
      }
    );


    /*
     * Planner continues without cache.
     */
    return null;
  }
}


/*
 * Save hybrid candidate result.
 *
 * Returns:
 * true  -> cached successfully
 * false -> cache unavailable/failed
 */
export async function setCachedPlaces(
  params,
  data,
  ttlSeconds =
    DEFAULT_TTL_SECONDS
) {
  let key = null;


  try {
    const client =
      await getRedisClient();


    if (!client) {
      return false;
    }


    key =
      buildPlaceCacheKey(
        params
      );


    const sanitizedData =
      sanitizeResultForCache(
        data
      );


    /*
     * Do not cache invalid result.
     */
    if (
      !sanitizedData ||
      !Array.isArray(
        sanitizedData.places
      )
    ) {
      return false;
    }


    /*
     * Avoid caching empty provider
     * failures for 24 hours.
     *
     * Otherwise one temporary outage
     * could poison the cache.
     */
    if (
      sanitizedData.places.length === 0
    ) {
      console.warn(
        `Skipping empty place cache: ${key}`
      );

      return false;
    }


    const safeTTL =
      Math.max(
        60,
        Number(ttlSeconds) ||
        DEFAULT_TTL_SECONDS
      );


    await client.set(
      key,
      JSON.stringify(
        sanitizedData
      ),
      {
        EX: safeTTL,
      }
    );


    console.log(
      `Place cache SET: ${key} TTL=${safeTTL}s`
    );


    return true;

  } catch (error) {
    console.error(
      "Place cache write failed:",
      {
        key,
        message:
          error.message,
      }
    );


    return false;
  }
}


/*
 * Explicitly invalidate one
 * place candidate cache entry.
 *
 * Useful later for:
 * - admin refresh
 * - stale result refresh
 * - debugging
 */
export async function invalidatePlaceCache(
  params
) {
  try {
    const client =
      await getRedisClient();


    if (!client) {
      return false;
    }


    const key =
      buildPlaceCacheKey(
        params
      );


    const deletedCount =
      await client.del(key);


    console.log(
      `Place cache INVALIDATE: ${key}`
    );


    return deletedCount > 0;

  } catch (error) {
    console.error(
      "Place cache invalidation failed:",
      error.message
    );


    return false;
  }
}


/*
 * Optional helper for debugging.
 *
 * Returns remaining TTL in seconds.
 */
export async function getPlaceCacheTTL(
  params
) {
  try {
    const client =
      await getRedisClient();


    if (!client) {
      return null;
    }


    const key =
      buildPlaceCacheKey(
        params
      );


    return await client.ttl(
      key
    );

  } catch (error) {
    console.error(
      "Place cache TTL check failed:",
      error.message
    );


    return null;
  }
}