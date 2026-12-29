import mongoose from "mongoose";
import Expense from "../Models/Expense.js";
import Trip from "../Models/Trip.js";
import TripMember from "../Models/TripMember.js";

const isId = (value) => mongoose.Types.ObjectId.isValid(value);
const toPaise = (value) => Number.isInteger(value) ? value : Math.round(Number(value) * 100);
const toRupees = (paise) => Number((Number(paise || 0) / 100).toFixed(2));

const memberIds = async (tripId) => {
  const [trip, members] = await Promise.all([
    Trip.findById(tripId).select("owner").lean(),
    TripMember.find({ tripId }).select("userId").lean(),
  ]);
  return { trip, ids: new Set([trip?.owner, ...members.map((member) => member.userId)].filter(Boolean).map(String)) };
};

const normalizeSplits = ({ amountPaise, splitType, splitAmong, members }) => {
  const participants = (Array.isArray(splitAmong) ? splitAmong : []).filter((split) => split.userId);
  if (!participants.length) throw new Error("Select at least one participant.");
  if (participants.some((split) => !isId(split.userId) || !members.has(String(split.userId)))) throw new Error("Every participant must be a trip member.");
  if (splitType === "equal") {
    const base = Math.floor(amountPaise / participants.length);
    const remainder = amountPaise % participants.length;
    return participants.map((split, index) => ({ userId: split.userId, amountPaise: base + (index < remainder ? 1 : 0) }));
  }
  if (splitType === "exact") {
    const exact = participants.map((split) => ({ userId: split.userId, amountPaise: toPaise(split.amountPaise ?? split.amount) }));
    if (exact.some((split) => split.amountPaise < 0) || exact.reduce((sum, split) => sum + split.amountPaise, 0) !== amountPaise) throw new Error("Exact split amounts must equal the expense amount.");
    return exact;
  }
  if (splitType === "shares") {
    const totalShares = participants.reduce((sum, split) => sum + Number(split.shares || 0), 0);
    if (!Number.isInteger(totalShares) || totalShares <= 0) throw new Error("Shares must be positive integers.");
    let allocated = 0;
    return participants.map((split, index) => {
      const amount = index === participants.length - 1 ? amountPaise - allocated : Math.floor((amountPaise * Number(split.shares)) / totalShares);
      allocated += amount;
      return { userId: split.userId, shares: Number(split.shares), amountPaise: amount };
    });
  }
  throw new Error("splitType must be equal, exact, or shares.");
};

const responseExpense = (expense) => {
  const source = expense.toObject ? expense.toObject() : expense;
  const amountPaise = Number(source.amountPaise ?? toPaise(source.amount));
  return {
    ...source,
    amountPaise,
    amount: toRupees(amountPaise),
    splitAmong: (source.splitAmong || []).map((split) => ({ ...split, amountPaise: Number(split.amountPaise ?? toPaise(split.amount)), amount: toRupees(split.amountPaise ?? toPaise(split.amount)) })),
  };
};

export const addExpense = async (req, res) => {
  try {
    const { tripId } = req.params;
    const { title, description = "", category = "misc", paidBy, splitType = "equal", splitAmong, expenseDate, idempotencyKey } = req.body;
    const amountPaise = toPaise(req.body.amountPaise ?? req.body.amount);
    if (!isId(tripId) || !title?.trim() || !isId(paidBy) || !Number.isInteger(amountPaise) || amountPaise <= 0 || !idempotencyKey?.trim()) return res.status(400).json({ success: false, message: "title, positive amount, payer, and idempotencyKey are required." });
    const { trip, ids } = await memberIds(tripId);
    if (!trip) return res.status(404).json({ success: false, message: "Trip not found." });
    if (!ids.has(String(req.user._id)) || !ids.has(String(paidBy))) return res.status(403).json({ success: false, message: "Only trip members can add expenses." });
    const existing = await Expense.findOne({ tripId, idempotencyKey: idempotencyKey.trim() });
    if (existing) return res.status(200).json({ success: true, duplicate: true, expense: responseExpense(existing) });
    const splits = normalizeSplits({ amountPaise, splitType, splitAmong, members: ids });
    const expense = await Expense.create({ tripId, title: title.trim(), description, category, amountPaise, paidBy, splitType, splitAmong: splits, expenseDate, createdBy: req.user._id, idempotencyKey: idempotencyKey.trim() });
    return res.status(201).json({ success: true, expense: responseExpense(expense) });
  } catch (error) {
    if (error?.code === 11000) return res.status(200).json({ success: true, duplicate: true });
    return res.status(400).json({ success: false, message: error.message || "Unable to add expense." });
  }
};

export const getExpenses = async (req, res) => {
  if (!isId(req.params.tripId)) return res.status(400).json({ success: false, message: "Invalid trip." });
  const { trip, ids } = await memberIds(req.params.tripId);
  if (!trip) return res.status(404).json({ success: false, message: "Trip not found." });
  if (!ids.has(String(req.user._id))) return res.status(403).json({ success: false, message: "Only trip members can view expenses." });
  const expenses = await Expense.find({ tripId: req.params.tripId }).populate("paidBy", "name email").populate("createdBy", "name email").populate("splitAmong.userId", "name email").sort({ expenseDate: -1 }).lean();
  return res.json({ success: true, expenses: expenses.map(responseExpense) });
};

export const immutableExpense = (req, res) => res.status(405).json({ success: false, message: "Expenses are append-only. Add a correcting expense instead." });
