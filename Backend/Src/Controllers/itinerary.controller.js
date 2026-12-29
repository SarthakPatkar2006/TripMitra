import {
  createDayService,
  getTripDaysService,
  getDayService,
  updateDayService,
  deleteDayService
} from "../Services/itinerary.service.js";
import Trip from "../Models/Trip.js";
import TripMember from "../Models/TripMember.js";
import Itinerary from "../Models/Itinerary.js";

async function tripPermission(tripId, userId) {
  const trip = await Trip.findById(tripId).select("owner").lean();
  if (!trip) return { exists: false, isMember: false, isOwner: false };
  const isOwner = String(trip.owner) === String(userId);
  const isMember = isOwner || Boolean(await TripMember.exists({ tripId, userId }));
  return { exists: true, isMember, isOwner };
}

async function dayPermission(dayId, userId) {
  const day = await Itinerary.findById(dayId).select("tripId").lean();
  if (!day) return { day: null, ...(await tripPermission(null, userId)) };
  return { day, ...(await tripPermission(day.tripId, userId)) };
}

export const createDay = async (
  req,
  res
) => {
  try {
    const {
      tripId,
      dayNumber,
      date,
      notes
    } = req.body;

    const access = await tripPermission(tripId, req.user._id);
    if (!access.exists) return res.status(404).json({ success: false, message: "Trip not found." });
    if (!access.isOwner) return res.status(403).json({ success: false, message: "Only the trip owner can add itinerary days." });

    const day =
      await createDayService({
        tripId,
        dayNumber,
        date,
        notes
      });

    res.status(201).json({
      success: true,
      day
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
};

export const getTripDays = async (
  req,
  res
) => {
  try {
    const access = await tripPermission(req.params.tripId, req.user._id);
    if (!access.exists) return res.status(404).json({ success: false, message: "Trip not found." });
    if (!access.isMember) return res.status(403).json({ success: false, message: "Only trip members can view these days." });
    const days =
      await getTripDaysService(
        req.params.tripId
      );

    res.json({
      success: true,
      days
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
};

export const getDay = async (
  req,
  res
) => {
  try {
    const access = await dayPermission(req.params.id, req.user._id);
    if (!access.day) return res.status(404).json({ message: "Day not found" });
    if (!access.isMember) return res.status(403).json({ message: "Only trip members can view this day." });
    const day =
      await getDayService(
        req.params.id
      );

    if (!day) {
      return res.status(404).json({
        message: "Day not found"
      });
    }

    res.json({
      success: true,
      day
    });
  } catch (error) {
    res.status(500).json({
      message: error.message
    });
  }
};

export const updateDay = async (
  req,
  res
) => {
  try {
    const access = await dayPermission(req.params.id, req.user._id);
    if (!access.day) return res.status(404).json({ message: "Day not found" });
    if (!access.isOwner) return res.status(403).json({ message: "Only the trip owner can edit itinerary days." });
    const day =
      await updateDayService(
        req.params.id,
        req.body
      );

    if (!day) {
      return res.status(404).json({
        message: "Day not found"
      });
    }

    res.json({
      success: true,
      day
    });
  } catch (error) {
    res.status(500).json({
      message: error.message
    });
  }
};

export const deleteDay = async (
  req,
  res
) => {
  try {
    const access = await dayPermission(req.params.id, req.user._id);
    if (!access.day) return res.status(404).json({ message: "Day not found" });
    if (!access.isOwner) return res.status(403).json({ message: "Only the trip owner can delete itinerary days." });
    const day =
      await deleteDayService(
        req.params.id
      );

    if (!day) {
      return res.status(404).json({
        message: "Day not found"
      });
    }

    res.json({
      success: true,
      message:
        "Day deleted successfully"
    });
  } catch (error) {
    res.status(500).json({
      message: error.message
    });
  }
};
