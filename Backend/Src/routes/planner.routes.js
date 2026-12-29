import { Router } from "express";

import {
  getTripItinerary,
  getRecommendations,
  generateRoutePlan,
  replanTripDayRoute,

} from "../Controllers/planner.controller.js";

import {
  protect,
} from "../Middlewares/auth.middleware.js";
const router = Router();

router.get(
  "/:id/recommendations",
  protect,
  getRecommendations
);

router.post(
  "/:id/generate-itinerary",
  protect,
  generateRoutePlan
);

router.post(
  "/:id/replan-day-route",
  protect,
  replanTripDayRoute
);
// router.post(
//   "/:id/optimize-selected-places",
//   protect,
//   optimizeSelectedPlaces
// );
router.get(
  "/:id",
  protect,
  getTripItinerary
);

export default router;
