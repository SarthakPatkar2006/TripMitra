// import axios from "axios";
// import dotenv from "dotenv";

// import {
//   TRIP_TYPE_CATEGORIES,
//   LANDMARK_CATEGORIES,
//   LANDMARK_BOOST_TRIP_TYPES,
// } from "../Utils/plannerCategories.js";


// dotenv.config();


// const API_KEY =
//   process.env.GEOAPIFY_API_KEY;

// const BASE_URL =
//   "https://api.geoapify.com/v2/places";


// const PAGE_LIMIT = 20;
// const MAX_OFFSET = 40;


// /*
//  * Discovery is intentionally separate from
//  * trip-type itinerary retrieval.
//  */
// const DISCOVERY_CATEGORIES = {
//   restaurant: [
//     "catering.restaurant",
//   ],

//   cafe: [
//     "catering.cafe",
//   ],

//   food_stall: [
//     "catering.fast_food",
//     "catering.food_court",
//   ],

//   fast_food: [
//     "catering.fast_food",
//   ],

//   hotel: [
//     "accommodation.hotel",
//   ],

//   accommodation: [
//     "accommodation",
//   ],

//   shopping: [
//     "commercial.shopping_mall",
//     "commercial.marketplace",
//   ],

//   attraction: [
//     "tourism.attraction",
//     "tourism.sights",
//   ],
// };


// function normalizePlace(feature) {
//   const p =
//     feature.properties || {};


//   return {
//     place_id:
//       p.place_id ||
//       p.datasource?.raw_id ||
//       null,

//     name:
//       p.name ||
//       "Unknown",

//     formatted:
//       p.formatted ||
//       "",

//     latitude:
//       p.lat ??
//       feature.geometry
//         ?.coordinates?.[1],

//     longitude:
//       p.lon ??
//       feature.geometry
//         ?.coordinates?.[0],

//     categories:
//       p.categories ||
//       [],

//     wikidata:
//       p.wikidata ||
//       null,

//     wikipedia:
//       p.wikipedia ||
//       null,

//     website:
//       p.website ||
//       p.datasource?.raw?.website ||
//       null,

//     phone:
//       p.contact?.phone ||
//       p.datasource?.raw?.phone ||
//       null,

//     opening_hours:
//       p.opening_hours ||
//       null,

//     datasource:
//       p.datasource,

//     raw:
//       feature,

//     geometry:
//       feature.geometry,
//   };
// }


// function calculateDistanceKm(
//   lat1,
//   lon1,
//   lat2,
//   lon2
// ) {
//   const R = 6371;

//   const toRadians = (
//     value
//   ) =>
//     value * Math.PI / 180;


//   const dLat =
//     toRadians(
//       lat2 - lat1
//     );

//   const dLon =
//     toRadians(
//       lon2 - lon1
//     );


//   const a =
//     Math.sin(dLat / 2) ** 2 +
//     Math.cos(
//       toRadians(lat1)
//     ) *
//     Math.cos(
//       toRadians(lat2)
//     ) *
//     Math.sin(dLon / 2) ** 2;


//   const c =
//     2 *
//     Math.atan2(
//       Math.sqrt(a),
//       Math.sqrt(1 - a)
//     );


//   return R * c;
// }


// function deduplicateNormalizedPlaces(
//   places
// ) {
//   const unique =
//     new Map();


//   places.forEach((place) => {
//     if (
//       !place.name ||
//       !Number.isFinite(
//         Number(place.latitude)
//       ) ||
//       !Number.isFinite(
//         Number(place.longitude)
//       )
//     ) {
//       return;
//     }


//     const key =
//       place.place_id ||
//       `${place.name
//         .toLowerCase()
//         .trim()}_${Math.round(
//           Number(place.latitude) *
//             10000
//         )}_${Math.round(
//           Number(place.longitude) *
//             10000
//         )}`;


//     if (!unique.has(key)) {
//       unique.set(
//         key,
//         place
//       );
//     }
//   });


//   return [
//     ...unique.values(),
//   ];
// }


// async function fetchCategory(
//   category,
//   latitude,
//   longitude,
//   radius
// ) {
//   const requests = [];


//   for (
//     let offset = 0;
//     offset <= MAX_OFFSET;
//     offset += PAGE_LIMIT
//   ) {
//     requests.push(
//       axios.get(BASE_URL, {
//         params: {
//           categories:
//             category,

//           filter:
//             `circle:${longitude},${latitude},${radius}`,

//           bias:
//             `proximity:${longitude},${latitude}`,

//           limit:
//             PAGE_LIMIT,

//           offset,

//           apiKey:
//             API_KEY,
//         },
//       })
//     );
//   }


//   const responses =
//     await Promise.allSettled(
//       requests
//     );


//   const places = [];


//   responses.forEach(
//     (response) => {
//       if (
//         response.status !==
//         "fulfilled"
//       ) {
//         return;
//       }


//       const features =
//         response.value
//           .data
//           .features ||
//         [];


//       features.forEach(
//         (feature) => {
//           const prop =
//             feature.properties ||
//             {};


//           if (!prop.name) {
//             return;
//           }


//           places.push(
//             normalizePlace(
//               feature
//             )
//           );
//         }
//       );
//     }
//   );


//   return places;
// }


// /*
//  * Existing itinerary candidate retrieval.
//  *
//  * Keep this behavior for the normal planner.
//  */
// export async function fetchCandidatePlaces({
//   latitude,
//   longitude,
//   tripType,
//   radius = 20000,
// }) {
//   const categories =
//     TRIP_TYPE_CATEGORIES[
//       tripType
//     ] || [];


//   const finalCategories = [
//     ...categories,
//   ];


//   if (
//     LANDMARK_BOOST_TRIP_TYPES.has(
//       tripType
//     )
//   ) {
//     finalCategories.push(
//       ...LANDMARK_CATEGORIES
//     );
//   }


//   const uniqueCategories = [
//     ...new Set(
//       finalCategories
//     ),
//   ];


//   const results =
//     await Promise.allSettled(
//       uniqueCategories.map(
//         (category) =>
//           fetchCategory(
//             category,
//             latitude,
//             longitude,
//             radius
//           )
//       )
//     );


//   const merged = [];


//   results.forEach(
//     (response) => {
//       if (
//         response.status !==
//         "fulfilled"
//       ) {
//         return;
//       }

//       merged.push(
//         ...response.value
//       );
//     }
//   );


//   const places =
//     deduplicateNormalizedPlaces(
//       merged
//     );


//   places.sort(
//     (a, b) => {
//       const aw =
//         (a.wikipedia ? 1 : 0) +
//         (a.wikidata ? 1 : 0);

//       const bw =
//         (b.wikipedia ? 1 : 0) +
//         (b.wikidata ? 1 : 0);

//       return bw - aw;
//     }
//   );


//   console.log(
//     `Planner retrieval: ${tripType} -> ${places.length} places`
//   );


//   return places;
// }


// /*
//  * NEW:
//  * Nearby discovery for Copilot.
//  *
//  * This does NOT depend on tripType.
//  */
// export async function fetchNearbyPlaces({
//   latitude,
//   longitude,
//   placeType,
//   radius = 3000,
//   limit = 12,
// }) {
//   const categories =
//     DISCOVERY_CATEGORIES[
//       placeType
//     ] ||
//     DISCOVERY_CATEGORIES
//       .restaurant;


//   /*
//    * Nearby discovery does not need
//    * three pages per category.
//    *
//    * We intentionally use direct requests
//    * with proximity bias.
//    */
//   const requests =
//     categories.map(
//       (category) =>
//         axios.get(
//           BASE_URL,
//           {
//             params: {
//               categories:
//                 category,

//               filter:
//                 `circle:${longitude},${latitude},${radius}`,

//               bias:
//                 `proximity:${longitude},${latitude}`,

//               limit:
//   Math.max(
//     1,
//     Math.min(
//       Number(limit) || 12,
//       20
//     )
//   ),

//               apiKey:
//                 API_KEY,
//             },
//           }
//         )
//     );


//   const responses =
//     await Promise.allSettled(
//       requests
//     );


//   const merged = [];


// responses.forEach(
//   (response, index) => {
//     if (
//       response.status !==
//       "fulfilled"
//     ) {
//       console.error(
//         "Nearby Geoapify request failed:",
//         {
//           category:
//             categories[index],

//           status:
//             response.reason
//               ?.response
//               ?.status,

//           data:
//             response.reason
//               ?.response
//               ?.data,

//           message:
//             response.reason
//               ?.message,
//         }
//       );

//       return;
//     }

//     const features =
//       response.value
//         .data
//         .features ||
//       [];

//     console.log(
//       "Nearby Geoapify response:",
//       {
//         category:
//           categories[index],

//         latitude,
//         longitude,
//         radius,

//         featureCount:
//           features.length,
//       }
//     );


//       features.forEach(
//         (feature) => {
//           const properties =
//             feature.properties ||
//             {};


//           if (
//             !properties.name
//           ) {
//             return;
//           }


//           merged.push(
//             normalizePlace(
//               feature
//             )
//           );
//         }
//       );
//     }
//   );


//   const uniquePlaces =
//     deduplicateNormalizedPlaces(
//       merged
//     );


//   const enriched =
//     uniquePlaces.map(
//       (place) => {
//         const distanceKm =
//           calculateDistanceKm(
//             Number(latitude),
//             Number(longitude),
//             Number(
//               place.latitude
//             ),
//             Number(
//               place.longitude
//             )
//           );


//         return {
//           ...place,

//           distanceKm:
//             Number(
//               distanceKm.toFixed(
//                 2
//               )
//             ),

//           placeType,
//         };
//       }
//     );


//   /*
//    * Primary discovery ranking:
//    *
//    * 1. closer places
//    * 2. named/structured places
//    * 3. Wikipedia/Wikidata as small trust bonus
//    *
//    * Do not use your historical attraction score
//    * for restaurants/hotels.
//    */
//   enriched.sort(
//     (a, b) => {
//       const aTrust =
//         (a.wikipedia ? 0.2 : 0) +
//         (a.wikidata ? 0.1 : 0);

//       const bTrust =
//         (b.wikipedia ? 0.2 : 0) +
//         (b.wikidata ? 0.1 : 0);


//       const aScore =
//         -a.distanceKm +
//         aTrust;

//       const bScore =
//         -b.distanceKm +
//         bTrust;


//       return (
//         bScore - aScore
//       );
//     }
//   );


//   console.log(
//     `Nearby discovery: ${placeType} -> ${enriched.length} places`
//   );


//   return enriched.slice(
//     0,
//     Math.max(
//       1,
//       Math.min(
//         Number(limit) || 12,
//         20
//       )
//     )
//   );
// }
import axios from "axios";
import dotenv from "dotenv";

import {
  TRIP_TYPE_CATEGORIES,
  LANDMARK_CATEGORIES,
  LANDMARK_BOOST_TRIP_TYPES,
} from "../Utils/plannerCategories.js";


dotenv.config();


const API_KEY =
  process.env.GEOAPIFY_API_KEY;

const BASE_URL =
  "https://api.geoapify.com/v2/places";


const PAGE_LIMIT = 20;
const MAX_OFFSET = 40;


/*
 * Discovery is intentionally separate from
 * trip-type itinerary retrieval.
 */
const DISCOVERY_CATEGORIES = {
  restaurant: [
    "catering.restaurant",
  ],

  cafe: [
    "catering.cafe",
  ],

  food_stall: [
    "catering.fast_food",
    "catering.food_court",
  ],

  fast_food: [
    "catering.fast_food",
  ],

  hotel: [
    "accommodation.hotel",
  ],

  accommodation: [
    "accommodation",
  ],

  shopping: [
    "commercial.shopping_mall",
    "commercial.marketplace",
  ],

  attraction: [
    "tourism.attraction",
    "tourism.sights",
  ],
};


function normalizePlace(feature) {
  const p =
    feature.properties || {};


  return {
    place_id:
      p.place_id ||
      p.datasource?.raw_id ||
      null,

    name:
      p.name ||
      "Unknown",

    formatted:
      p.formatted ||
      "",

    latitude:
      p.lat ??
      feature.geometry
        ?.coordinates?.[1],

    longitude:
      p.lon ??
      feature.geometry
        ?.coordinates?.[0],

    categories:
      p.categories ||
      [],

    wikidata:
      p.wikidata ||
      null,

    wikipedia:
      p.wikipedia ||
      null,

    website:
      p.website ||
      p.datasource?.raw?.website ||
      null,

    phone:
      p.contact?.phone ||
      p.datasource?.raw?.phone ||
      null,

    opening_hours:
      p.opening_hours ||
      null,

    datasource:
      p.datasource,

    raw:
      feature,

    geometry:
      feature.geometry,
  };
}


function calculateDistanceKm(
  lat1,
  lon1,
  lat2,
  lon2
) {
  const R = 6371;

  const toRadians = (
    value
  ) =>
    value * Math.PI / 180;


  const dLat =
    toRadians(
      lat2 - lat1
    );

  const dLon =
    toRadians(
      lon2 - lon1
    );


  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(
      toRadians(lat1)
    ) *
    Math.cos(
      toRadians(lat2)
    ) *
    Math.sin(dLon / 2) ** 2;


  const c =
    2 *
    Math.atan2(
      Math.sqrt(a),
      Math.sqrt(1 - a)
    );


  return R * c;
}


function deduplicateNormalizedPlaces(
  places
) {
  const unique =
    new Map();


  places.forEach((place) => {
    if (
      !place.name ||
      !Number.isFinite(
        Number(place.latitude)
      ) ||
      !Number.isFinite(
        Number(place.longitude)
      )
    ) {
      return;
    }


    const key =
      place.place_id ||
      `${place.name
        .toLowerCase()
        .trim()}_${Math.round(
          Number(place.latitude) *
            10000
        )}_${Math.round(
          Number(place.longitude) *
            10000
        )}`;


    if (!unique.has(key)) {
      unique.set(
        key,
        place
      );
    }
  });


  return [
    ...unique.values(),
  ];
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
          categories:
            category,

          filter:
            `circle:${longitude},${latitude},${radius}`,

          bias:
            `proximity:${longitude},${latitude}`,

          limit:
            PAGE_LIMIT,

          offset,

          apiKey:
            API_KEY,
        },
      })
    );
  }


  const responses =
    await Promise.allSettled(
      requests
    );


  const places = [];


  responses.forEach(
    (response) => {
      if (
        response.status !==
        "fulfilled"
      ) {
        return;
      }


      const features =
        response.value
          .data
          .features ||
        [];


      features.forEach(
        (feature) => {
          const prop =
            feature.properties ||
            {};


          if (!prop.name) {
            return;
          }


          places.push(
            normalizePlace(
              feature
            )
          );
        }
      );
    }
  );


  return places;
}


/*
 * Existing itinerary candidate retrieval.
 *
 * Keep this behavior for the normal planner.
 */
export async function fetchCandidatePlaces({
  latitude,
  longitude,
  tripType,
  radius = 20000,
}) {
  const categories =
    TRIP_TYPE_CATEGORIES[
      tripType
    ] || [];


  const finalCategories = [
    ...categories,
  ];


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
    ...new Set(
      finalCategories
    ),
  ];


  const results =
    await Promise.allSettled(
      uniqueCategories.map(
        (category) =>
          fetchCategory(
            category,
            latitude,
            longitude,
            radius
          )
      )
    );


  const merged = [];


  results.forEach(
    (response) => {
      if (
        response.status !==
        "fulfilled"
      ) {
        return;
      }

      merged.push(
        ...response.value
      );
    }
  );


  const places =
    deduplicateNormalizedPlaces(
      merged
    );


  places.sort(
    (a, b) => {
      const aw =
        (a.wikipedia ? 1 : 0) +
        (a.wikidata ? 1 : 0);

      const bw =
        (b.wikipedia ? 1 : 0) +
        (b.wikidata ? 1 : 0);

      return bw - aw;
    }
  );


  console.log(
    `Planner retrieval: ${tripType} -> ${places.length} places`
  );


  return places;
}


/*
 * NEW:
 * Nearby discovery for Copilot.
 *
 * This does NOT depend on tripType.
 */
export async function fetchNearbyPlaces({
  latitude,
  longitude,
  placeType,
  radius = 3000,
  limit = 12,
}) {
  const categories =
    DISCOVERY_CATEGORIES[
      placeType
    ] ||
    DISCOVERY_CATEGORIES
      .restaurant;


  /*
   * Nearby discovery does not need
   * three pages per category.
   *
   * We intentionally use direct requests
   * with proximity bias.
   */
  const requests =
    categories.map(
      (category) =>
        axios.get(
          BASE_URL,
          {
            params: {
              categories:
                category,

              filter:
                `circle:${longitude},${latitude},${radius}`,

              bias:
                `proximity:${longitude},${latitude}`,

              limit: 20,

              apiKey:
                API_KEY,
            },
          }
        )
    );


  const responses =
    await Promise.allSettled(
      requests
    );


  const merged = [];


  responses.forEach(
    (response) => {
      if (
        response.status !==
        "fulfilled"
      ) {
        return;
      }


      const features =
        response.value
          .data
          .features ||
        [];


      features.forEach(
        (feature) => {
          const properties =
            feature.properties ||
            {};


          if (
            !properties.name
          ) {
            return;
          }


          merged.push(
            normalizePlace(
              feature
            )
          );
        }
      );
    }
  );


  const uniquePlaces =
    deduplicateNormalizedPlaces(
      merged
    );


  const enriched =
    uniquePlaces.map(
      (place) => {
        const distanceKm =
          calculateDistanceKm(
            Number(latitude),
            Number(longitude),
            Number(
              place.latitude
            ),
            Number(
              place.longitude
            )
          );


        return {
          ...place,

          distanceKm:
            Number(
              distanceKm.toFixed(
                2
              )
            ),

          placeType,
        };
      }
    );


  /*
   * Primary discovery ranking:
   *
   * 1. closer places
   * 2. named/structured places
   * 3. Wikipedia/Wikidata as small trust bonus
   *
   * Do not use your historical attraction score
   * for restaurants/hotels.
   */
  enriched.sort(
    (a, b) => {
      const aTrust =
        (a.wikipedia ? 0.2 : 0) +
        (a.wikidata ? 0.1 : 0);

      const bTrust =
        (b.wikipedia ? 0.2 : 0) +
        (b.wikidata ? 0.1 : 0);


      const aScore =
        -a.distanceKm +
        aTrust;

      const bScore =
        -b.distanceKm +
        bTrust;


      return (
        bScore - aScore
      );
    }
  );


  console.log(
    `Nearby discovery: ${placeType} -> ${enriched.length} places`
  );


  return enriched.slice(
    0,
    Math.max(
      1,
      Math.min(
        Number(limit) || 12,
        20
      )
    )
  );
}