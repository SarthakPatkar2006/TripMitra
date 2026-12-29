export const TRIP_TYPE_CATEGORIES = {

  historical: [
    "heritage",
    "heritage.unesco",
    "tourism.sights",
    "tourism.attraction",
    "tourism.sights.archaeological_site",
    "tourism.sights.battlefield",
    "tourism.sights.building",
    "tourism.sights.bridge",
    "tourism.sights.castle",
    "tourism.sights.city_gate",
    "tourism.sights.city_hall",
    "tourism.sights.fort",
    "tourism.sights.manor",
    "tourism.sights.memorial",
    "tourism.sights.mine",
    "tourism.sights.monastery",
    "tourism.sights.ruines",
    "tourism.sights.tower",
    "tourism.sights.windmill",
    "entertainment.museum",
    "building.historic",
    "memorial"
  ],

  nature: [
    "natural",
    "natural.forest",
    "natural.mountain",
    "natural.mountain.peak",
    "natural.mountain.cliff",
    "natural.mountain.hill",
    "natural.water",
    "natural.water.bay",
    "natural.water.river_system",
    "natural.water.spring",
    "natural.water.hot_spring",
    "natural.water.reef",
    "natural.wetland",
    "natural.protected_area",
    "natural.coastal",
    "national_park",
    "leisure.park",
    "leisure.park.garden",
    "leisure.park.nature_reserve",
    "tourism.attraction.viewpoint"
  ],

  beach: [
    "beach",
    "beach.beach_resort",
    "natural.coastal",
    "natural.water",
    "natural.water.sea",
    "natural.water.bay",
    "tourism.attraction.viewpoint",
    "man_made.pier",
    "maritime.marina"
  ],

  religious: [
    "religion.place_of_worship",
    "religion.place_of_worship.hinduism",
    "religion.place_of_worship.christianity",
    "religion.place_of_worship.islam",
    "religion.place_of_worship.sikhism",
    "religion.place_of_worship.buddhism",
    "tourism.sights.place_of_worship",
    "tourism.sights.place_of_worship.temple",
    "tourism.sights.place_of_worship.church",
    "tourism.sights.place_of_worship.cathedral",
    "tourism.sights.place_of_worship.shrine",
    "tourism.sights.monastery"
  ],

  food: [
    "catering.restaurant",
    "catering.cafe",
    "catering.food_court",
    "catering.pub",
    "catering.fast_food",
    "catering.restaurant.indian",
    "catering.restaurant.italian",
    "catering.restaurant.chinese",
    "catering.restaurant.japanese",
    "catering.restaurant.seafood",
    "catering.restaurant.regional",
    "catering.restaurant.international",
    "catering.restaurant.street_food",
    "catering.restaurant.regional",
    "catering.cafe.coffee_shop",
    "catering.cafe.dessert",
    "catering.cafe.tea",
    "catering.ice_cream"
  ],

  adventure: [
    "entertainment.activity_park",
    "entertainment.activity_park.climbing",
    "entertainment.flying_fox",
    "camping",
    "camping.camp_site",
    "camping.caravan_site",
    "natural.mountain",
    "natural.mountain.cave_entrance",
    "natural.water.whitewater",
    "commercial.outdoor_and_sport.water_sports",
    "sport.horse_riding",
    "sport.dive_centre",
    "leisure.picnic"
  ],

  wildlife: [
    "national_park",
    "natural.protected_area",
    "entertainment.zoo",
    "natural.forest",
    "natural.wetland",
    "natural.water",
    "natural.mountain",
    "leisure.park.nature_reserve"
  ],

  family: [
    "entertainment.theme_park",
    "entertainment.water_park",
    "entertainment.zoo",
    "entertainment.aquarium",
    "entertainment.museum",
    "leisure.park",
    "leisure.playground",
    "tourism.attraction",
    "catering.restaurant",
    "catering.cafe"
  ],

  romantic: [
    "tourism.attraction.viewpoint",
    "leisure.park.garden",
    "beach",
    "natural.water",
    "natural.coastal",
    "catering.restaurant",
    "catering.cafe",
    "leisure.spa",
    "tourism.attraction.fountain"
  ],

  luxury: [
    "accommodation.hotel",
    "leisure.spa",
    "maritime.marina",
    "catering.restaurant",
    "commercial.shopping_mall",
    "tourism.attraction",
    "commercial.jewelry"
  ],

  solo: [
    "entertainment.museum",
    "education.library",
    "tourism.attraction",
    "tourism.sights",
    "leisure.park",
    "catering.cafe",
    "tourism.attraction.viewpoint"
  ],

  mix: [
    "tourism.attraction",
    "tourism.sights",
    "leisure.park",
    "natural",
    "entertainment.museum",
    "religion.place_of_worship",
    "catering.restaurant",
    "catering.cafe"
  ]

};

export const LANDMARK_CATEGORIES = [
  "tourism.attraction",
  "tourism.sights",
  "heritage",
  "heritage.unesco",
  "entertainment.museum"
];

export const LANDMARK_BOOST_TRIP_TYPES = new Set([
  "historical",
  "religious",
  "family",
  "nature"
]);
