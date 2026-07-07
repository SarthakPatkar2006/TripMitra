import mongoose from "mongoose";
import Trip from "../Models/Trip.js";
import Expense from "../Models/Expense.js";

const round = (num) =>
  Math.round(Number(num || 0) * 100) / 100;

export const getTripFinanceSummary = async (
  tripId
) => {
  if (
    !mongoose.Types.ObjectId.isValid(
      tripId
    )
  ) {
    const error =
      new Error("Invalid trip ID");

    error.statusCode = 400;

    throw error;
  }

  const objectTripId =
    new mongoose.Types.ObjectId(
      tripId.toString()
    );

  const [trip, totalSpentResult] =
    await Promise.all([
      Trip.findById(objectTripId)
        .select("budget")
        .lean(),

      Expense.aggregate([
        {
          $match: {
            tripId:
              objectTripId,
          },
        },
        {
          $group: {
            _id: null,

            totalSpent: {
              $sum: "$amount",
            },
          },
        },
      ]),
    ]);

  if (!trip) {
    const error =
      new Error("Trip not found");

    error.statusCode = 404;

    throw error;
  }

  const totalSpent =
    Number(
      totalSpentResult?.[0]
        ?.totalSpent || 0
    );

  const budget =
    Number(
      trip.budget || 0
    );

  const remainingBudget =
    round(
      budget - totalSpent
    );

  const budgetUsage =
    budget > 0
      ? round(
          (totalSpent / budget) *
            100
        )
      : 0;

  let budgetStatus =
    "safe";

  if (budgetUsage >= 100) {
    budgetStatus =
      "over_budget";
  } else if (
    budgetUsage >= 85
  ) {
    budgetStatus =
      "near_limit";
  }

  return {
    budget:
      round(budget),

    totalSpent:
      round(totalSpent),

    remainingBudget,

    budgetUsage,

    budgetStatus,
  };
};