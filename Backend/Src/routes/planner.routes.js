import { Router } from "express";
import {
  getTripItinerary,
  getRecommendations,
  createAITrip,
  getPlaceSummary,
  replanTripDay,
  handleCopilotMessage,
  addCopilotSuggestion
} from "../Controllers/planner.controller.js";

import { protect } from "../Middlewares/auth.middleware.js";

const router = Router();

/*
 * GET /api/planner/:id/recommendations?page=1&limit=20
 */
router.get(
  "/:id/recommendations",
  protect,
  getRecommendations
);

/*
 * POST /api/planner/:id/create-ai-trip
 */
router.post(
  "/:id/create-ai-trip",
  protect,
  createAITrip
);

/*
 * POST /api/planner/:id/replan
 */
router.post(
  "/:id/replan",
  protect,
  replanTripDay
);

/*
 * POST /api/planner/place-summary
 */
router.post(
  "/place-summary",
  protect,
  getPlaceSummary
);

/*
 * GET /api/planner/:id
 */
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
router.get(
  "/:id",
  protect,
  getTripItinerary
);

export default router;