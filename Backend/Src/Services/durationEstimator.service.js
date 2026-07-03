const DURATION_MAP = {
  museum: 120,
  fort: 120,
  castle: 120,
  monument: 60,
  memorial: 45,
  temple: 45,
  church: 40,
  mosque: 40,
  zoo: 180,
  park: 60,
  beach: 180,
  waterfall: 120,
  viewpoint: 30,
  shopping_mall: 180,
  restaurant: 90,
  art_gallery: 90,
};

export function estimateDuration(categories = []) {
  const categoryString = categories.join(" ").toLowerCase();

  for (const [key, value] of Object.entries(DURATION_MAP)) {
    if (categoryString.includes(key)) {
      return value;
    }
  }

  return 60;
}