const normalizeInstruction = (instruction = "") =>
  instruction
    .toLowerCase()
    .trim();

const containsAny = (text, keywords) =>
  keywords.some((keyword) =>
    text.includes(keyword)
  );

const extractMaxActivities = (text) => {
  const patterns = [
    /(?:maximum|max|only|keep)\s+(\d+)\s+(?:activities|places|stops)/i,
    /(\d+)\s+(?:activities|places|stops)\s+(?:only|max|maximum)/i,
  ];

  for (const pattern of patterns) {
    const match = text.match(pattern);

    if (match) {
      const value = Number(match[1]);

      if (
        Number.isInteger(value) &&
        value >= 1 &&
        value <= 10
      ) {
        return value;
      }
    }
  }

  return null;
};

const CATEGORY_KEYWORDS = {
  food: [
    "food",
    "restaurant",
    "restaurants",
    "cafe",
    "cafes",
    "local cuisine",
    "street food",
  ],

  historical: [
    "historical",
    "history",
    "heritage",
    "fort",
    "palace",
    "museum",
  ],

  nature: [
    "nature",
    "garden",
    "park",
    "lake",
    "waterfall",
    "scenic",
  ],

  religious: [
    "religious",
    "temple",
    "church",
    "mosque",
    "spiritual",
  ],

  romantic: [
    "romantic",
    "couple",
    "sunset",
    "date",
  ],

  adventure: [
    "adventure",
    "trek",
    "trekking",
    "hiking",
    "sports",
  ],

  shopping: [
    "shopping",
    "market",
    "mall",
  ],

  nightlife: [
    "nightlife",
    "club",
    "bar",
    "pub",
  ],
};

const extractPreferredCategories = (text) => {
  const categories = [];

  for (const [category, keywords] of Object.entries(
    CATEGORY_KEYWORDS
  )) {
    if (containsAny(text, keywords)) {
      categories.push(category);
    }
  }

  return [...new Set(categories)];
};

const extractExcludedCategories = (text) => {
  const excluded = [];

  for (const [category, keywords] of Object.entries(
    CATEGORY_KEYWORDS
  )) {
    const shouldExclude = keywords.some((keyword) =>
      [
        `avoid ${keyword}`,
        `no ${keyword}`,
        `remove ${keyword}`,
        `without ${keyword}`,
        `exclude ${keyword}`,
      ].some((phrase) => text.includes(phrase))
    );

    if (shouldExclude) {
      excluded.push(category);
    }
  }

  return [...new Set(excluded)];
};

export const parseReplanInstruction = ({
  instruction,
  explicitTargetDay,
}) => {
  const text = normalizeInstruction(instruction);

  if (!text) {
    throw new Error(
      "Replanning instruction is required."
    );
  }

  let budgetMultiplier = 1.0;

  if (
    containsAny(text, [
      "cheaper",
      "reduce cost",
      "reduce budget",
      "save money",
      "budget friendly",
      "budget-friendly",
      "less expensive",
      "lower cost",
    ])
  ) {
    budgetMultiplier = 0.7;
  }

  if (
    containsAny(text, [
      "much cheaper",
      "very cheap",
      "minimum cost",
      "lowest cost",
    ])
  ) {
    budgetMultiplier = 0.5;
  }

  if (
    containsAny(text, [
      "premium",
      "luxury",
      "more expensive",
    ])
  ) {
    budgetMultiplier = 1.3;
  }

  const minimizeTravel = containsAny(text, [
    "reduce travel",
    "less travel",
    "minimize travel",
    "shorter route",
    "nearby",
    "closer places",
    "less distance",
  ]);

  let pace = null;

  if (
    containsAny(text, [
      "relaxed",
      "slow pace",
      "less tiring",
      "i am tired",
      "i'm tired",
      "easy day",
    ])
  ) {
    pace = "relaxed";
  }

  if (
    containsAny(text, [
      "packed",
      "more places",
      "busy day",
      "maximize places",
    ])
  ) {
    pace = "packed";
  }

  return {
    targetDay: Number(explicitTargetDay),

    budgetMultiplier,

    minimizeTravel,

    maxActivities:
      extractMaxActivities(text),

    pace,

    preferredCategories:
      extractPreferredCategories(text),

    excludedCategories:
      extractExcludedCategories(text),
  };
};