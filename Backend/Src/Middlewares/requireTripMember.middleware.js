import mongoose from "mongoose";
import Trip from "../Models/Trip.js";
import TripMember from "../Models/TripMember.js";

export default async function requireTripMember(req, res, next) {
  try {
    const tripId = req.params.tripId;
    if (!mongoose.Types.ObjectId.isValid(tripId)) return res.status(400).json({ success: false, message: "Invalid trip." });
    const trip = await Trip.findById(tripId).select("owner").lean();
    if (!trip) return res.status(404).json({ success: false, message: "Trip not found." });
    const userId = req.user?._id || req.user?.id;
    const isOwner = String(trip.owner) === String(userId);
    const isMember = isOwner || Boolean(await TripMember.exists({ tripId, userId }));
    if (!isMember) return res.status(403).json({ success: false, message: "Only trip members can access this information." });
    req.trip = trip;
    return next();
  } catch (error) {
    console.error("Trip membership check failed:", error);
    return res.status(500).json({ success: false, message: "Could not verify trip access." });
  }
}
