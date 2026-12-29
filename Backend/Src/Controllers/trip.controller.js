import mongoose from "mongoose";
import { resolveDestination } from "../Services/geocode.service.js";
import Trip from "../Models/Trip.js";
import TripMember from "../Models/TripMember.js";
import Itinerary from "../Models/Itinerary.js";
import Activity from "../Models/Activity.js";
import Invitation from "../Models/Invitation.js";
import Expense from "../Models/Expense.js";
import Notification from "../Models/Notification.js";
import TripWallet from "../Models/TripWallet.js";
import WalletTransaction from "../Models/WalletTransaction.js";

const getUserId = (req) => req.user._id || req.user.id;

const isTripOwner = (trip, userId) => trip.owner.toString() === userId.toString();
const validTripTypes = [
  "adventure",
  "historical",
  "nature",
  "beach",
  "religious",
  "food",
  "wildlife",
  "romantic",
  "family",
  "luxury",
  "solo",
  "mix"
];
const canAccessTrip = async (tripId, userId) => {
  const trip = await Trip.findById(tripId);

  if (!trip) {
    return { trip: null, role: "none" };
  }

  if (isTripOwner(trip, userId)) {
    return { trip, role: "owner" };
  }

  const membership = await TripMember.findOne({
    tripId,
    userId
  });

  return {
    trip,
    role: membership ? membership.role : "none"
  };
};

export const createTrip = async (req, res) => {
  try {
    const {
  title,
  origin,
  destination,
  startDate,
  endDate,
  budget,
  tripType,
  travelStyle,
  transportPreference,
  accommodationType,
  numberOfTravelers,
  accommodationAddress,
  localMode
} = req.body;

 if (
  !origin ||
  !destination ||
  !startDate ||
  !endDate ||
  !budget ||
  !tripType
) {
  return res.status(400).json({
    message:
      "Origin, destination, dates, budget and trip type are required"
  });
}
if (Number(budget) <= 0) {
  return res.status(400).json({
    message: "Budget must be greater than 0"
  });
}
if (!validTripTypes.includes(tripType)) {
  return res.status(400).json({
    message: "Invalid trip type"
  });
}


    const start = new Date(startDate);
    const end = new Date(endDate);

    if (
      Number.isNaN(start.getTime()) ||
      Number.isNaN(end.getTime())
    ) {
      return res.status(400).json({
        message: "Invalid trip dates"
      });
    }

    if (end < start) {
      return res.status(400).json({
        message: "End date cannot be before start date"
      });
    }

    const travelers = Number(numberOfTravelers || 1);
    if (!Number.isInteger(travelers) || travelers < 1 || travelers > 100 ||
        (localMode && !["drive", "walk", "bicycle"].includes(localMode))) {
      return res.status(400).json({ message: "Invalid group size or local travel mode." });
    }
    let accommodationLocation;
    if (typeof accommodationAddress === "string" && accommodationAddress.trim()) {
      try {
        const resolved = await resolveDestination(accommodationAddress.trim());
        if (!Number.isFinite(resolved.latitude) || !Number.isFinite(resolved.longitude) ||
            ["city", "town", "village", "country", "state"].includes(resolved.result_type)) {
          return res.status(400).json({ message: "Enter a specific accommodation address." });
        }
        accommodationLocation = { address: resolved.formatted, latitude: resolved.latitude, longitude: resolved.longitude };
      } catch {
        return res.status(400).json({ message: "Could not locate the accommodation address." });
      }
    }

   const newTrip = await Trip.create({
  title: title?.trim() || `${destination.trim()} Trip`,
  origin: origin.trim(),
  destination: destination.trim(),
  startDate: start,
  endDate: end,
  budget: Number(budget),

  tripType,

  travelStyle: travelStyle || "balanced",
  transportPreference,
  accommodationType,
  numberOfTravelers: travelers,
  accommodationLocation,
  localMode: localMode || "drive",
  owner: req.user._id
});

    await TripMember.create({
      tripId: newTrip._id,
      userId: req.user._id,
      role: "owner"
    });

    res.status(201).json({
      success: true,
      message: "Trip created successfully",
      trip: newTrip
    });
  } catch (error) {
    console.error("Error creating trip:", error);

    res.status(500).json({
      message: "Server error creating trip"
    });
  }
};

export const getTrips = async (req, res) => {
  try {
    const userId = getUserId(req);

    const memberships = await TripMember.find({
      userId
    }).select("tripId");

    const memberTripIds = memberships.map(
      (member) => member.tripId
    );

    const trips = await Trip.find({
      $or: [
        { owner: userId },
        { _id: { $in: memberTripIds } }
      ]
    }).sort({ startDate: 1 });

    res.status(200).json({
      success: true,
      count: trips.length,
      trips
    });
  } catch (error) {
    console.error(
      "Error fetching user trips:",
      error
    );

    res.status(500).json({
      message: "Server error fetching trips"
    });
  }
};

export const getTripById = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = getUserId(req);
    const { trip, role } = await canAccessTrip(id, userId);

    if (!trip) {
      return res.status(404).json({ message: "Trip not found" });
    }

    if (role === "none") {
      return res.status(403).json({ message: "You are not authorized to view this trip" });
    }

    res.status(200).json({
      success: true,
      trip,
      userRole: role
    });
  } catch (error) {
    console.error("Error fetching trip details:", error);
    res.status(500).json({ message: "Server error fetching trip details" });
  }
};

export const updateTrip = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = getUserId(req);
    const trip = await Trip.findById(id);

    if (!trip) {
      return res.status(404).json({ message: "Trip not found" });
    }

    if (!isTripOwner(trip, userId)) {
      return res.status(403).json({ message: "Only the owner can edit this trip" });
    }

    const allowedFields = [
      "title",
      "origin",
      "destination",
      "startDate",
      "endDate",
      "budget",
      "description",
      "tripType",
      "status",
      "travelStyle",
      "transportPreference",
      "accommodationType",
      "numberOfTravelers"
    ];

    const updates = {};
    allowedFields.forEach((field) => {
      if (req.body[field] !== undefined) {
        updates[field] = req.body[field];
      }
    });
    if (
  updates.tripType &&
  !validTripTypes.includes(updates.tripType)
) {
  return res.status(400).json({
    message: "Invalid trip type"
  });
}
const start = updates.startDate
  ? new Date(updates.startDate)
  : trip.startDate;

const end = updates.endDate
  ? new Date(updates.endDate)
  : trip.endDate;

if (end < start) {
  return res.status(400).json({
    message: "End date cannot be before start date"
  });
}
    const updatedTrip = await Trip.findByIdAndUpdate(id, updates, {
      new: true,
      runValidators: true
    });

    res.status(200).json({
      success: true,
      trip: updatedTrip
    });
  } catch (error) {
    console.error("Error updating trip:", error);
    res.status(500).json({ message: "Server error updating trip" });
  }
};

export const deleteTrip = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = getUserId(req);
    const trip = await Trip.findById(id);

    if (!trip) {
      return res.status(404).json({ message: "Trip not found" });
    }

    if (!isTripOwner(trip, userId)) {
      return res.status(403).json({ message: "Only the trip owner can delete this trip" });
    }

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        const itineraries = await Itinerary.find({ tripId: id }).session(session);
        const itineraryIds = itineraries.map((itinerary) => itinerary._id);
        await Activity.deleteMany({ itineraryId: { $in: itineraryIds } }, { session });
        await Itinerary.deleteMany({ tripId: id }, { session });
        await TripMember.deleteMany({ tripId: id }, { session });
        await Invitation.deleteMany({ tripId: id }, { session });
        await Expense.deleteMany({ tripId: id }, { session });
        await TripWallet.deleteMany({ tripId: id }, { session });
        await WalletTransaction.deleteMany({ tripId: id }, { session });
        await Notification.deleteMany({ tripId: id }, { session });
        await Trip.deleteOne({ _id: trip._id, owner: userId }, { session });
      });
    } finally {
      await session.endSession();
    }

    res.status(200).json({
      success: true,
      message: "Trip completely deleted"
    });
  } catch (error) {
    console.error("Error deleting trip:", error);
    res.status(500).json({ message: "Server error deleting trip" });
  }
};

export const getTripMembers = async (req, res) => {
  try {
    const { tripId } = req.params;
    const userId = getUserId(req);
    const { trip, role } = await canAccessTrip(tripId, userId);

    if (!trip) {
      return res.status(404).json({ message: "Trip not found" });
    }

    if (role === "none") {
      return res.status(403).json({ message: "You are not authorized to view members" });
    }

    const members = await TripMember.find({ tripId })
      .populate("userId", "name email")
      .sort({ role: -1, createdAt: 1 });

    res.status(200).json({
      success: true,
      count: members.length,
      members
    });
  } catch (error) {
    console.error("Error fetching trip members:", error);
    res.status(500).json({ message: "Server error fetching trip members" });
  }
};
