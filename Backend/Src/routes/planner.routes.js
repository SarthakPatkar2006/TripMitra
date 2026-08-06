import { Router } from "express";

import {
  getTripItinerary,
  getRecommendations,
  createAITrip,
  getPlaceSummary,
  replanTripDay,
  handleCopilotMessage,
  addCopilotSuggestion,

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
  "/:id/create-ai-trip",
  protect,
  createAITrip
);

router.post(
  "/:id/replan",
  protect,
  replanTripDay
);

router.post(
  "/place-summary",
  protect,
  getPlaceSummary
);

router.post(
  "/:id/copilot",
  protect,
  handleCopilotMessage
);

router.post(
  "/:id/add-suggestion",
  protect,
  addCopilotSuggestion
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