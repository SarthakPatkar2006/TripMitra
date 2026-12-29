import { Router } from "express";
import { protect } from "../Middlewares/auth.middleware.js";
import requireTripMember from "../Middlewares/requireTripMember.middleware.js";

import {
  getFinanceSummary,
  getCategoryAnalytics,
  getTimeline,
  getSettlements
} from "../Controllers/finance.controller.js";

const router = Router();
console.log(
  "Finance routes loaded"
);
router.get(
  "/trips/:tripId/finance/summary",
  protect,
  requireTripMember,
  getFinanceSummary
);

router.get(
  "/trips/:tripId/finance/categories",
  protect,
  requireTripMember,
  getCategoryAnalytics
);

router.get(
  "/trips/:tripId/finance/timeline",
  protect,
  requireTripMember,
  getTimeline
);

router.get(
  "/trips/:tripId/settlements",
  protect,
  requireTripMember,
  getSettlements
);
export default router;
