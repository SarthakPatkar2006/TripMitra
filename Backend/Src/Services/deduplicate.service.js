const EXCLUDED_KEYWORDS = [
  "parking",
  "ticket",
  "ticket office",
  "entrance",
  "exit",
  "toilet",
  "washroom",
  "restroom",
  "atm",
  "bus stop",
  "taxi",
  "charging station",
  "fuel",
  "petrol",
  "gas station"
];

const roundCoordinate = (value) =>
  Math.round(value * 1000) / 1000;

function isUnwanted(place) {
  const text = [
    place.name,
    place.formatted,
    ...(place.categories || [])
  ]
    .join(" ")
    .toLowerCase();

  return EXCLUDED_KEYWORDS.some((word) =>
    text.includes(word)
  );
}

function buildKey(place) {
  const lat =
    roundCoordinate(
      place.lat ||
      place.geometry?.coordinates?.[1] ||
      0
    );

  const lon =
    roundCoordinate(
      place.lon ||
      place.geometry?.coordinates?.[0] ||
      0
    );

  const name =
    String(place.name || "")
      .toLowerCase()
      .trim();

  return `${name}_${lat}_${lon}`;
}

export function deduplicatePlaces(places = []) {
  const unique = new Map();

  for (const place of places) {

    if (!place.name) continue;

    if (isUnwanted(place)) continue;

    const key = buildKey(place);

    if (!unique.has(key)) {
      unique.set(key, place);
      continue;
    }

    const existing = unique.get(key);

    const existingScore =
      (existing.wikipedia ? 3 : 0) +
      (existing.wikidata ? 2 : 0) +
      (existing.categories?.length || 0);

    const newScore =
      (place.wikipedia ? 3 : 0) +
      (place.wikidata ? 2 : 0) +
      (place.categories?.length || 0);

    if (newScore > existingScore) {
      unique.set(key, place);
    }
  }

  return [...unique.values()];
}