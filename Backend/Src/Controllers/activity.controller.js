import Activity from "../Models/Activity.js";
import Itinerary from "../Models/Itinerary.js";
import Trip from "../Models/Trip.js";
import TripMember from "../Models/TripMember.js";
import { resolveGeoapifyAddress } from "../Services/geocode.service.js";

async function tripAccessForDay(dayId, userId) {
  const day = await Itinerary.findById(dayId).select("tripId").lean();
  if (!day) return { day: null, allowed: false };
  const trip = await Trip.findById(day.tripId).select("owner").lean();
  if (!trip) return { day, allowed: false };
  const allowed = String(trip.owner) === String(userId) || Boolean(await TripMember.exists({ tripId: trip._id, userId }));
  return { day, allowed };
}

export async function addActivity(req, res) {
  try {

    const {
      itineraryId,
      title,
      description,
      location,
      estimatedDuration,
      coordinates,
    } = req.body;

    if (!itineraryId || !title) {
      return res.status(400).json({
        message: "Itinerary ID and title are required"
      });
    }

    const itinerary = await Itinerary.findById(itineraryId);
    if (!itinerary) return res.status(404).json({ message: "Itinerary day not found." });
    const access = await tripAccessForDay(itineraryId, req.user._id);
    if (!access.allowed) return res.status(403).json({ message: "Only trip members can add stops." });
    let resolvedCoordinates = coordinates;
    if (!Number.isFinite(Number(coordinates?.latitude)) || !Number.isFinite(Number(coordinates?.longitude))) {
      const resolved = await resolveGeoapifyAddress(location || title);
      resolvedCoordinates = { latitude: resolved.latitude, longitude: resolved.longitude };
    }
    const routeOrder = await Activity.countDocuments({ itineraryId });
    const activity =
      await Activity.create({
        itineraryId,
        title,
        description,
        location: location || title,
        coordinates: resolvedCoordinates,
        estimatedDuration: Math.max(15, Math.min(480, Number(estimatedDuration) || 60)),
        routeOrder: routeOrder + 1
      });

    res.status(201).json({
      success: true,
      activity
    });

  } catch (error) {

    console.error(error);

    res.status(500).json({
      message: "Internal Server Error"
    });

  }
}

export async function updateActivity(req, res) {
  try {
    const { id } = req.params;
    const activity = await Activity.findById(id);
    if (!activity) {
      return res.status(404).json({ message: "Activity not found" });
    }
    const access = await tripAccessForDay(activity.itineraryId, req.user._id);
    if (!access.allowed) return res.status(403).json({ message: "Only trip members can update stops." });
    const allowedFields = ["title", "description", "location", "estimatedDuration", "isCompleted"];
    for (const field of allowedFields) if (req.body[field] !== undefined) activity[field] = req.body[field];
    await activity.save();
    return res.status(200).json({ success: true, activity });
  } catch (error) {

    console.error(error);

    res.status(500).json({
      message: "Internal Server Error"
    });

  }
}

export async function markActivityVisited(req, res) {
  try {
    if (typeof req.body?.isCompleted !== "boolean") return res.status(400).json({ success: false, message: "isCompleted must be true or false." });
    const activity = await Activity.findById(req.params.id);
    if (!activity) return res.status(404).json({ success: false, message: "Stop not found." });
    const access = await tripAccessForDay(activity.itineraryId, req.user._id);
    if (!access.allowed) return res.status(403).json({ success: false, message: "Only trip members can update this stop." });
    activity.isCompleted = req.body.isCompleted;
    await activity.save();
    return res.json({ success: true, activity });
  } catch (error) {
    console.error("Mark stop visited failed:", error);
    return res.status(500).json({ success: false, message: "Could not update this stop." });
  }
}

export async function deleteActivity(req, res) {
  try {
    const { id } = req.params;
    const activity = await Activity.findById(id);
    if (!activity) {
      return res.status(404).json({ message: "Activity not found" });
    }

    const access = await tripAccessForDay(activity.itineraryId, req.user._id);
    if (!access.allowed) return res.status(403).json({ message: "Only trip members can remove stops." });
    await activity.deleteOne();

    return res.status(200).json({ success: true, message: "Activity deleted successfully" });

  } catch (error) {

    console.error(error);

    res.status(500).json({
      message: "Internal Server Error"
    });

  }
}
