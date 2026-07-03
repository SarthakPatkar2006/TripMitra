const COST_MAP = {
  museum: 250,
  fort: 100,
  castle: 200,
  monument: 80,
  memorial: 50,
  temple: 100,
  church: 80,
  mosque: 80,
  zoo: 400,
  park: 30,
  beach: 0,
  waterfall: 0,
  viewpoint: 0,
  garden: 50,
  shopping_mall: 800,
  restaurant: 600,
  art_gallery: 200,
};

export function estimateCost(categories = []) {
  const categoryString = categories.join(" ").toLowerCase();

  for (const [key, value] of Object.entries(COST_MAP)) {
    if (categoryString.includes(key)) {
      return value;
    }
  }

  return 150;
}