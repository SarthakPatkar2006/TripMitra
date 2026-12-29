const dayNames = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

// Parse a conservative subset of OSM opening_hours. Unknown syntax stays unknown.
export function parseWeeklyHours(value) {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (text === "24/7") return Object.fromEntries(dayNames.map((_, i) => [i, [["00:00", "23:59"]]]));
  const result = Object.fromEntries(dayNames.map((_, i) => [i, []]));
  const clauses = text.split(";").map(x => x.trim()).filter(Boolean);
  if (!clauses.length) return null;
  for (const clause of clauses) {
    const match = clause.match(/^((?:Mo|Tu|We|Th|Fr|Sa|Su)(?:[-,](?:Mo|Tu|We|Th|Fr|Sa|Su))*)\s+(.+)$/);
    if (!match) return null;
    const days = new Set();
    for (const part of match[1].split(",")) {
      const range = part.split("-").map(d => dayNames.indexOf(d));
      if (range.length === 1) days.add(range[0]);
      else if (range.length === 2 && range[0] <= range[1]) {
        for (let i = range[0]; i <= range[1]; i++) days.add(i);
      } else return null;
    }
    let windows = [];
    if (!["off", "closed"].includes(match[2])) {
      windows = match[2].split(",").map(x => x.trim().split("-"));
      if (windows.some(w => w.length !== 2 || !w.every(t => clock.test(t)) || w[0] >= w[1])) return null;
    }
    for (const day of days) result[day] = windows;
  }
  return result;
}

export function classifyPlace(place) {
  const raw = place.rawProperties || {};
  const categories = (place.categories || []).map(String).join(" ").toLowerCase();
  const name = String(cleanPlaceText(place.name) || "").toLowerCase().trim();
  const sensitive = /(?:^|[. _])(cemetery|graveyard|crematorium)(?:$|[. _])/.test(categories)
    || /tower of silence|\bdakhma\b|\bdokhma\b/.test(name);
  const privateAccess = ["private", "no"].includes(String(raw.access || "").toLowerCase());
  const institution = /(?:^|[. _])(office|hostel|university|college|residential)(?:$|[. _])/.test(categories)
    || /\b(university gate|college gate|hostel|research institute|science academy)\b/.test(name);
  const specific = /museum|palace|fort|wada|mahal|temple|cave|garden|park|hill|lake|memorial|gallery|monument|masjid|mosque|church|zoo|nursery/.test(name)
    || /tourism\.(museum|sights|viewpoint)|historic\.|leisure\.park/.test(categories);
  const ambiguous = !specific && (!name || name.split(/\s+/).length < 2 || /^(?:tourism\.attraction|attraction)$/.test(categories.trim()));
  const reason = sensitive ? "Sensitive site; confirm visitor suitability"
    : privateAccess ? "Access is marked private or prohibited"
    : institution ? "Institutional location; tourist access unverified"
    : ambiguous ? "Place identity is too ambiguous to recommend confidently" : null;
  return {
    recommend: !reason,
    accessStatus: sensitive || privateAccess ? "restricted_or_sensitive" : reason ? "needs_review" : "unverified",
    reason,
    openingHoursByWeekday: parseWeeklyHours(raw.opening_hours || place.openingHours),
  };
}

// Merge only matching names at nearby coordinates. A museum and its hill remain distinct.
export function deduplicateRecommendedPlaces(places) {
  const result = [];
  const canonical = (name) => String(cleanPlaceText(name) || "").normalize("NFKC")
    .toLowerCase().replace(/[^\p{L}\p{N} ]/gu, " ").replace(/\s+/g, " ").trim().replace(/ hill$/, "");
  const near = (a, b) => {
    const lat = (Number(a.latitude) + Number(b.latitude)) * Math.PI / 360;
    const dy = (Number(a.latitude) - Number(b.latitude)) * 111.2;
    const dx = (Number(a.longitude) - Number(b.longitude)) * 111.2 * Math.cos(lat);
    return Number.isFinite(dx) && Number.isFinite(dy) && Math.hypot(dx, dy) <= 0.6;
  };
  for (const place of places) {
    if (!result.some(other => (place.place_id && place.place_id === other.place_id)
      || (canonical(place.name) === canonical(other.name) && near(place, other)))) result.push(place);
  }
  return result;
}

export function reviewSelectedPlaces(places) {
  const unique = new Set(deduplicateRecommendedPlaces(places));
  return places.flatMap(place => {
    const review = classifyPlace(place);
    const reason = !unique.has(place) ? "Possible duplicate of another selected place" : review.reason;
    return reason ? [{ name: cleanPlaceText(place.name), reason }] : [];
  });
}

export function cleanPlaceText(value) {
  if (typeof value !== "string") return value;
  return value.replace(/&#(x[\da-f]+|\d+);/gi, (match, code) => {
    const n = code[0].toLowerCase() === "x" ? parseInt(code.slice(1), 16) : Number(code);
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : " ";
  }).replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();
}

