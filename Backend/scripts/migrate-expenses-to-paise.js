import dotenv from "dotenv";
import mongoose from "mongoose";
import Expense from "../Src/Models/Expense.js";

dotenv.config();

const toPaise = (value) => Math.round(Number(value || 0) * 100);

try {
  if (!process.env.MONGO_URL) throw new Error("MONGO_URL is required");
  await mongoose.connect(process.env.MONGO_URL);
  const legacyExpenses = await Expense.collection.find({ amountPaise: { $exists: false } }).toArray();
  const operations = legacyExpenses.map((expense) => ({
    updateOne: {
      filter: { _id: expense._id },
      update: {
        $set: {
          amountPaise: toPaise(expense.amount),
          idempotencyKey: `legacy:${expense._id}`,
          splitType: expense.splitType === "custom" ? "exact" : (expense.splitType || "equal"),
          splitAmong: (expense.splitAmong || []).map((split) => ({
            ...split,
            amountPaise: toPaise(split.amount),
          })),
        },
        $unset: { amount: "", "splitAmong.$[].amount": "" },
      },
    },
  }));
  if (operations.length) await Expense.collection.bulkWrite(operations, { ordered: false });
  console.log(`Migrated ${operations.length} expenses to integer paise.`);
} finally {
  await mongoose.disconnect();
}
