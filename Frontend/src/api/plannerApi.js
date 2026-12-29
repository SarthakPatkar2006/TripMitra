import api from "./axiosInstance";

export const getTripItinerary = (tripId) =>
  api.get(`/planner/${tripId}`);

export const replanDayRoute = (tripId, dayNumber, startAddress) =>
  api.post(`/planner/${tripId}/replan-day-route`, { dayNumber, startAddress });
