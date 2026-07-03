import { callAI } from "../Utils/aiProviders.js";
import {
  parseReplanInstruction,
} from "./replanIntent.service.js";


const ALLOWED_INTENTS = new Set([
  "REPLAN_DAY",
  "DISCOVER_NEARBY",
  "COMBINED",
]);


const ALLOWED_PACES = new Set([
  "relaxed",
  "balanced",
  "packed",
]);


const ALLOWED_CATEGORIES = new Set([
  "food",
  "historical",
  "nature",
  "religious",
  "romantic",
  "adventure",
  "shopping",
  "nightlife",
  "museum",
  "beach",
  "wildlife",
  "family",
  "luxury",
]);


const ALLOWED_PLACE_TYPES = new Set([
  "restaurant",
  "cafe",
  "food_stall",
  "fast_food",
  "hotel",
  "accommodation",
  "shopping",
  "attraction",
]);


const ALLOWED_ANCHOR_MODES = new Set([
  "last_activity",
  "day_route",
  "city_center",
]);


const clamp = (value, min, max) =>
  Math.min(
    Math.max(value, min),
    max
  );


const cleanAIJson = (response) => {
  if (
    typeof response !== "string" ||
    !response.trim()
  ) {
    throw new Error(
      "Empty AI intent response."
    );
  }

  let cleaned = response
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  const start =
    cleaned.indexOf("{");

  const end =
    cleaned.lastIndexOf("}");

  if (
    start === -1 ||
    end === -1 ||
    end < start
  ) {
    throw new Error(
      "AI response did not contain valid JSON."
    );
  }

  return JSON.parse(
    cleaned.substring(
      start,
      end + 1
    )
  );
};


const normalizeTargetDay = (
  targetDay
) => {
  const value =
    Number(targetDay);

  return Number.isInteger(value) &&
    value > 0
    ? value
    : 1;
};


const normalizeCategories = (
  categories
) => {
  if (!Array.isArray(categories)) {
    return [];
  }

  return [
    ...new Set(
      categories
        .filter(
          (category) =>
            typeof category === "string"
        )
        .map(
          (category) =>
            category
              .toLowerCase()
              .trim()
        )
        .filter(
          (category) =>
            ALLOWED_CATEGORIES.has(
              category
            )
        )
    ),
  ];
};


const normalizeReplanFields = (
  raw = {}
) => {
  const rawBudgetMultiplier =
    Number(raw.budgetMultiplier);

  const budgetMultiplier =
    Number.isFinite(
      rawBudgetMultiplier
    )
      ? clamp(
          rawBudgetMultiplier,
          0.3,
          1.5
        )
      : 1.0;


  const rawMaxActivities =
    Number(raw.maxActivities);

  const maxActivities =
    Number.isInteger(
      rawMaxActivities
    )
      ? clamp(
          rawMaxActivities,
          1,
          8
        )
      : null;


  const rawPace =
    typeof raw.pace === "string"
      ? raw.pace
          .toLowerCase()
          .trim()
      : null;


  const pace =
    ALLOWED_PACES.has(rawPace)
      ? rawPace
      : null;


  const preferredCategories =
    normalizeCategories(
      raw.preferredCategories
    );


  const excludedCategories =
    normalizeCategories(
      raw.excludedCategories
    ).filter(
      (category) =>
        !preferredCategories.includes(
          category
        )
    );


  return {
    budgetMultiplier,

    minimizeTravel:
      raw.minimizeTravel === true,

    maxActivities,

    pace,

    preferredCategories,

    excludedCategories,
  };
};


const normalizeDiscoveryFields = (
  raw = {}
) => {
  const rawPlaceType =
    typeof raw.placeType === "string"
      ? raw.placeType
          .toLowerCase()
          .trim()
      : "restaurant";


  const placeType =
    ALLOWED_PLACE_TYPES.has(
      rawPlaceType
    )
      ? rawPlaceType
      : "restaurant";


  const rawAnchorMode =
    typeof raw.anchorMode === "string"
      ? raw.anchorMode
          .toLowerCase()
          .trim()
      : "last_activity";


  const anchorMode =
    ALLOWED_ANCHOR_MODES.has(
      rawAnchorMode
    )
      ? rawAnchorMode
      : "last_activity";


  const rawRadiusKm =
    Number(raw.radiusKm);


  const radiusKm =
    Number.isFinite(rawRadiusKm)
      ? clamp(
          rawRadiusKm,
          0.5,
          10
        )
      : 3;


  return {
    placeType,

    anchorMode,

    radiusKm,

    query:
      typeof raw.query === "string"
        ? raw.query
            .trim()
            .slice(0, 200)
        : "",
  };
};


const normalizeIntentSummary = (
  raw
) =>
  typeof raw?.intentSummary === "string"
    ? raw.intentSummary
        .trim()
        .slice(0, 300)
    : "";


const normalizeReplanIntent = ({
  raw,
  targetDay,
}) => ({
  intent:
    "REPLAN_DAY",

  targetDay:
    normalizeTargetDay(
      targetDay
    ),

  ...normalizeReplanFields(
    raw
  ),

  intentSummary:
    normalizeIntentSummary(
      raw
    ),
});


const normalizeDiscoveryIntent = ({
  raw,
  targetDay,
}) => ({
  intent:
    "DISCOVER_NEARBY",

  targetDay:
    normalizeTargetDay(
      targetDay
    ),

  ...normalizeDiscoveryFields(
    raw
  ),

  intentSummary:
    normalizeIntentSummary(
      raw
    ),
});


const normalizeCombinedIntent = ({
  raw,
  targetDay,
}) => ({
  intent:
    "COMBINED",

  targetDay:
    normalizeTargetDay(
      targetDay
    ),

  ...normalizeReplanFields(
    raw
  ),

  ...normalizeDiscoveryFields(
    raw
  ),

  intentSummary:
    normalizeIntentSummary(
      raw
    ),
});


const detectPlaceType = (
  text
) => {
  if (
    text.includes("street food") ||
    text.includes("food stall") ||
    text.includes("food stalls") ||
    text.includes("stall")
  ) {
    return "food_stall";
  }

  if (
    text.includes("fast food")
  ) {
    return "fast_food";
  }

  if (
    text.includes("cafe") ||
    text.includes("cafes") ||
    text.includes("coffee")
  ) {
    return "cafe";
  }

  if (
    text.includes("accommodation") ||
    text.includes("places to stay")
  ) {
    return "accommodation";
  }

  if (
    text.includes("hotel") ||
    text.includes("hotels") ||
    text.includes("stay")
  ) {
    return "hotel";
  }

  if (
    text.includes("shopping") ||
    text.includes("mall") ||
    text.includes("market")
  ) {
    return "shopping";
  }

  if (
    text.includes("attraction") ||
    text.includes("attractions") ||
    text.includes("sightseeing")
  ) {
    return "attraction";
  }

  return "restaurant";
};


const hasDiscoverySignal = (
  text
) => {
  const signals = [
    "show nearby",
    "find nearby",
    "suggest nearby",
    "nearby restaurant",
    "nearby restaurants",
    "nearby cafe",
    "nearby cafes",
    "nearby food",
    "nearby hotel",
    "nearby hotels",
    "food stall",
    "food stalls",
    "street food",
    "restaurants near",
    "restaurant near",
    "cafes near",
    "cafe near",
    "hotels near",
    "hotel near",
    "near my route",
    "near the route",
    "near my last stop",
    "around my last stop",
    "close to my route",
    "close to last stop",
  ];

  return signals.some(
    (signal) =>
      text.includes(signal)
  );
};


const hasReplanSignal = (
  text
) => {
  const signals = [
    "make this day",
    "make my day",
    "make tomorrow",
    "replan",
    "regenerate",
    "optimize",
    "cheaper",
    "budget friendly",
    "budget-friendly",
    "spend less",
    "reduce cost",
    "less travel",
    "reduce travel",
    "shorter route",
    "compact route",
    "less commuting",
    "relaxed",
    "packed",
    "tired",
    "exhausted",
    "avoid ",
    "remove ",
    "exclude ",
    "add more",
    "include more",
    "prioritize",
    "fewer activities",
    "more activities",
  ];

  return signals.some(
    (signal) =>
      text.includes(signal)
  );
};


const deterministicIntentFallback = ({
  instruction,
  targetDay,
}) => {
  const safeInstruction =
    typeof instruction === "string"
      ? instruction.trim()
      : "";

  const text =
    safeInstruction.toLowerCase();


  const discoveryDetected =
    hasDiscoverySignal(text);

  const replanDetected =
    hasReplanSignal(text);


  if (
    discoveryDetected &&
    replanDetected
  ) {
    const fallback =
      parseReplanInstruction({
        instruction:
          safeInstruction,

        explicitTargetDay:
          targetDay,
      });


    return {
      intent:
        "COMBINED",

      targetDay:
        normalizeTargetDay(
          targetDay
        ),

      ...normalizeReplanFields(
        fallback
      ),

      placeType:
        detectPlaceType(
          text
        ),

      anchorMode:
        "last_activity",

      radiusKm:
        3,

      query:
        safeInstruction
          .slice(0, 200),

      intentSummary:
        "Modify the selected day and discover relevant nearby places.",

      extractionMode:
        "fallback",
    };
  }


  if (discoveryDetected) {
    return {
      intent:
        "DISCOVER_NEARBY",

      targetDay:
        normalizeTargetDay(
          targetDay
        ),

      placeType:
        detectPlaceType(
          text
        ),

      anchorMode:
        "last_activity",

      radiusKm:
        3,

      query:
        safeInstruction
          .slice(0, 200),

      intentSummary:
        "Find nearby places around the current day route.",

      extractionMode:
        "fallback",
    };
  }


  const fallback =
    parseReplanInstruction({
      instruction:
        safeInstruction,

      explicitTargetDay:
        targetDay,
    });


  return {
    intent:
      "REPLAN_DAY",

    targetDay:
      normalizeTargetDay(
        targetDay
      ),

    ...normalizeReplanFields(
      fallback
    ),

    intentSummary:
      "Constraints extracted using deterministic fallback rules.",

    extractionMode:
      "fallback",
  };
};


export async function extractAICopilotIntent({
  instruction,
  targetDay,
  tripContext,
}) {
  const safeInstruction =
    typeof instruction === "string"
      ? instruction
          .trim()
          .slice(0, 1000)
      : "";


  if (!safeInstruction) {
    throw new Error(
      "Copilot instruction is required."
    );
  }


  const safeTripContext =
    tripContext &&
    typeof tripContext === "object"
      ? tripContext
      : {};


  const prompt = `
You are TripMitra AI, an intent router and constraint extraction engine for a travel copilot.

Your task is NOT to generate an itinerary and NOT to generate places.

Classify the user's request into exactly ONE of these routing outcomes:

1. REPLAN_DAY
2. DISCOVER_NEARBY
3. COMBINED


INTENT DEFINITIONS

1. REPLAN_DAY

Use when the user wants to MODIFY, REGENERATE or OPTIMIZE the selected itinerary day.

Examples:
- make this day cheaper
- reduce travel
- make it relaxed
- remove museums
- add more food experiences to the plan
- make tomorrow packed
- spend 30 percent less


2. DISCOVER_NEARBY

Use when the user only wants to SEE, FIND, BROWSE, SUGGEST or CHOOSE nearby places without also requesting itinerary modification.

Examples:
- show nearby restaurants
- suggest food stalls nearby
- find cafes near my route
- what hotels are nearby
- show restaurants near my last stop
- suggest local food places nearby


3. COMBINED

Use when the SAME user request contains BOTH:

A) a request to modify or optimize the itinerary day

AND

B) a request to discover, show, find, browse or suggest nearby places.

Examples:
- make this day cheaper and show nearby restaurants
- reduce travel and suggest cafes near my route
- make tomorrow relaxed, then find nearby food stalls
- avoid museums and show hotels near the last stop
- optimize this day and suggest nearby attractions


IMPORTANT DISTINCTION

"Add local food to my itinerary"
-> REPLAN_DAY

"Show nearby local food places"
-> DISCOVER_NEARBY

"Suggest restaurants near my route"
-> DISCOVER_NEARBY

"Make my plan include more food"
-> REPLAN_DAY

"Make my plan cheaper and show nearby restaurants"
-> COMBINED


CURRENT TRIP CONTEXT

Destination:
${safeTripContext.destination ?? "Unknown"}

Trip Type:
${safeTripContext.tripType ?? "Unknown"}

Travel Style:
${safeTripContext.travelStyle ?? "balanced"}

Total Trip Budget:
${safeTripContext.budget ?? 0}

Total Trip Days:
${safeTripContext.totalDays ?? 0}

Target Day:
${normalizeTargetDay(targetDay)}

Current Day Estimated Cost:
${safeTripContext.currentDayCost ?? 0}

Current Day Activity Count:
${safeTripContext.currentActivityCount ?? 0}


USER REQUEST

${safeInstruction}


Return ONLY valid JSON in exactly this shape:

{
  "intent": "REPLAN_DAY",
  "budgetMultiplier": 1.0,
  "minimizeTravel": false,
  "maxActivities": null,
  "pace": null,
  "preferredCategories": [],
  "excludedCategories": [],
  "placeType": null,
  "anchorMode": null,
  "radiusKm": null,
  "query": "",
  "intentSummary": ""
}


REPLAN FIELDS

budgetMultiplier:
- no budget request -> 1.0
- slightly cheaper -> 0.85
- cheaper / budget friendly -> 0.70
- much cheaper / very cheap -> 0.50
- minimum cost -> 0.40
- premium -> 1.20
- luxury -> 1.30

minimizeTravel:
true only for:
- less travel
- compact route
- nearby stops
- shorter route
- reduced commuting

maxActivities:
- exact integer only when explicitly requested
- tired / exhausted / easy day -> 3
- otherwise null

pace:
- "relaxed"
- "balanced"
- "packed"
- null

preferredCategories allowed:
[
  "food",
  "historical",
  "nature",
  "religious",
  "romantic",
  "adventure",
  "shopping",
  "nightlife",
  "museum",
  "beach",
  "wildlife",
  "family",
  "luxury"
]

excludedCategories:
same allowed values only


DISCOVERY FIELDS

placeType allowed:
[
  "restaurant",
  "cafe",
  "food_stall",
  "fast_food",
  "hotel",
  "accommodation",
  "shopping",
  "attraction"
]

anchorMode allowed:
[
  "last_activity",
  "day_route",
  "city_center"
]

Default anchorMode:
"last_activity"

Default radiusKm:
3

Use:
- restaurant for restaurants/local dining
- cafe for cafes/coffee
- food_stall for stalls/street food
- fast_food for fast food
- hotel for hotels
- accommodation for general stays
- shopping for malls/markets/shopping
- attraction for nearby attractions/sightseeing


COMBINED RULES

For COMBINED:
- populate ALL relevant replan fields
- populate ALL relevant discovery fields
- do not drop either part of the request

Example:

User:
"Make this day cheaper and show nearby restaurants"

Output:
{
  "intent": "COMBINED",
  "budgetMultiplier": 0.70,
  "minimizeTravel": false,
  "maxActivities": null,
  "pace": null,
  "preferredCategories": [],
  "excludedCategories": [],
  "placeType": "restaurant",
  "anchorMode": "last_activity",
  "radiusKm": 3,
  "query": "nearby restaurants",
  "intentSummary": "Reduce the selected day's cost and discover nearby restaurants."
}


User:
"Reduce travel, avoid museums and suggest cafes near my route"

Output:
{
  "intent": "COMBINED",
  "budgetMultiplier": 1.0,
  "minimizeTravel": true,
  "maxActivities": null,
  "pace": null,
  "preferredCategories": [],
  "excludedCategories": ["museum"],
  "placeType": "cafe",
  "anchorMode": "day_route",
  "radiusKm": 3,
  "query": "cafes near my route",
  "intentSummary": "Reduce travel, avoid museums and discover cafes near the day route."
}


IMPORTANT:
- Return JSON only.
- Never return markdown.
- Never generate places.
- Never generate an itinerary.
- Never invent unsupported enum values.
- Never modify targetDay.
- Use COMBINED only when both modification and discovery are explicitly present.
`;


  try {
    const response =
      await callAI(prompt);


    const parsed =
      cleanAIJson(response);


    const rawIntent =
      typeof parsed.intent === "string"
        ? parsed.intent
            .toUpperCase()
            .trim()
        : "REPLAN_DAY";


    const intent =
      ALLOWED_INTENTS.has(
        rawIntent
      )
        ? rawIntent
        : "REPLAN_DAY";


    if (
      intent ===
      "DISCOVER_NEARBY"
    ) {
      return {
        ...normalizeDiscoveryIntent({
          raw:
            parsed,

          targetDay,
        }),

        extractionMode:
          "ai",
      };
    }


    if (
      intent ===
      "COMBINED"
    ) {
      return {
        ...normalizeCombinedIntent({
          raw:
            parsed,

          targetDay,
        }),

        extractionMode:
          "ai",
      };
    }


    return {
      ...normalizeReplanIntent({
        raw:
          parsed,

        targetDay,
      }),

      extractionMode:
        "ai",
    };

  } catch (error) {
    console.error(
      "AI Copilot Intent Error:",
      error.message
    );


    return deterministicIntentFallback({
      instruction:
        safeInstruction,

      targetDay,
    });
  }
}


/*
 * Compatibility wrapper.
 *
 * Existing /replan endpoint can continue
 * calling extractAIReplanIntent().
 *
 * Discovery-only requests become neutral
 * replan constraints.
 *
 * Combined requests preserve only the
 * replan portion because /replan itself
 * is still a replanning endpoint.
 */
export async function extractAIReplanIntent(
  args
) {
  const result =
    await extractAICopilotIntent(
      args
    );


  if (
    result.intent ===
    "DISCOVER_NEARBY"
  ) {
    return {
      targetDay:
        normalizeTargetDay(
          args.targetDay
        ),

      budgetMultiplier:
        1.0,

      minimizeTravel:
        false,

      maxActivities:
        null,

      pace:
        null,

      preferredCategories:
        [],

      excludedCategories:
        [],

      intentSummary:
        result.intentSummary,

      extractionMode:
        result.extractionMode,
    };
  }


  if (
    result.intent ===
    "COMBINED"
  ) {
    return {
      targetDay:
        result.targetDay,

      budgetMultiplier:
        result.budgetMultiplier,

      minimizeTravel:
        result.minimizeTravel,

      maxActivities:
        result.maxActivities,

      pace:
        result.pace,

      preferredCategories:
        result.preferredCategories,

      excludedCategories:
        result.excludedCategories,

      intentSummary:
        result.intentSummary,

      extractionMode:
        result.extractionMode,
    };
  }


  return result;
}