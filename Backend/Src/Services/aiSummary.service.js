import { callAI } from "../Utils/aiProviders.js";

export async function generatePlaceSummary({
  destination,
  tripType,
  place,
}) {
  const prompt = `
You are TripMitra AI, an expert travel planner.

Generate a travel recommendation for the attraction below.

Destination:
${destination}

Trip Type:
${tripType}

Place Name:
${place.name}

Category:
${place.category}

Rating:
${place.rating ?? "Unknown"}

Address:
${place.formatted ?? "Unknown"}

Return ONLY valid JSON.

{
  "whyVisit": "",
  "bestTime": "",
  "idealFor": [
    "",
    "",
    ""
  ],
  "travelTip": "",
  "estimatedVisitDuration": "",
  "recommendedBudget": "",
  "aiRecommendation": "Highly Recommended"
}

Rules:

- whyVisit → 40-60 words
- bestTime → one short sentence
- idealFor → exactly 3 items
- travelTip → one practical tip
- estimatedVisitDuration → e.g. "1-2 Hours"
- recommendedBudget → e.g. "₹200-₹500"
- aiRecommendation → one of:
    Highly Recommended
    Recommended
    Worth Visiting

Return JSON only.
`;

try {
  const response = await callAI(prompt);

  if (!response) {
    throw new Error("Empty AI response");
  }

  let cleaned = response.trim();

  // Remove markdown fences
  cleaned = cleaned
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  // Remove any text before first {
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");

  if (start !== -1 && end !== -1) {
    cleaned = cleaned.substring(start, end + 1);
  }

  return JSON.parse(cleaned);

} catch (error) {
  console.error("AI Summary Error:", error);

  return {
    whyVisit: `${place.name} is one of the recommended attractions in ${destination} for ${tripType} travelers.`,
    bestTime: "Morning or evening.",
    idealFor: [
      "Families",
      "History Lovers",
      "Solo Travelers"
    ],
    travelTip:
      "Carry water and wear comfortable shoes.",
    estimatedVisitDuration: "1-2 Hours",
    recommendedBudget: "₹100-₹300",
    aiRecommendation: "Recommended",
  };
}
}