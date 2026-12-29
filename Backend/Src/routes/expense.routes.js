import { Router } from "express";
import { protect } from "../Middlewares/auth.middleware.js";
import requireTripMember from "../Middlewares/requireTripMember.middleware.js";

import {
  addExpense,
  getExpenses,
  updateExpense,
  deleteExpense
} from "../Controllers/expense.controller.js";

const router = Router();

router.post(
  "/trips/:tripId/expenses",
  protect,
  requireTripMember,
  addExpense
);

router.get(
  "/trips/:tripId/expenses",
  protect,
  requireTripMember,
  getExpenses
);

router.put(
  "/expenses/:expenseId",
  protect,
  updateExpense
);

router.delete(
  "/expenses/:expenseId",
  protect,
  deleteExpense
);

export default router;
