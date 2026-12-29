import React, { useState, useEffect } from "react";
import { useParams, Link, useNavigate, useSearchParams } from "react-router-dom";
import api from "../api/axiosInstance";
import "./TripDetails.css";
import TripDashboardView from "../components/trip/TripDashboardView";
import { AlertTriangle, X } from "lucide-react";

export default function TripDetails() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [activeTab, setActiveTab] = useState(() => ["overview", "planner", "members", "expenses"].includes(searchParams.get("tab")) ? searchParams.get("tab") : "overview");
  const [trip, setTrip] = useState(null);
  const [itinerary, setItinerary] = useState([]);
  const [userRole, setUserRole] = useState("member");
  const [activeDay, setActiveDay] = useState(1);

  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");
  const [members, setMembers] = useState([]);
  const [actionError, setActionError] = useState("");
  const [confirmAction, setConfirmAction] = useState(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const currentDayData = itinerary.find((day) => Number(day.dayNumber) === Number(activeDay));

  // Day Modal
  const [showAddDayModal, setShowAddDayModal] = useState(false);
  const [newDay, setNewDay] = useState({ date: "", notes: "" });

  // Activity Modal
  const [showActivityModal, setShowActivityModal] = useState(false);
  const [newActivity, setNewActivity] = useState({
    title: "",
    description: "",
    location: "",
  });

  useEffect(() => {
    fetchTripData();
    fetchMembers();
  }, [id]);

  const fetchTripData = async () => {
    try {
      setIsLoading(true);
      setError("");

      const tripRes = await api.get(`/trips/${id}`);
      const loadedTrip = tripRes.data.trip || tripRes.data;
      setTrip(loadedTrip);
      setUserRole(tripRes.data.userRole || "member");

      const planRes = await api.get(`/planner/${id}`);
      const days = planRes.data.days || [];
      setTrip({ ...loadedTrip, tripSummary: planRes.data.trip?.tripSummary || loadedTrip.tripSummary });
      setItinerary(days);

      if (days.length > 0 && !days.find((d) => d.dayNumber === activeDay)) {
        setActiveDay(days[0].dayNumber);
      }
    } catch (err) {
      console.error(err);
      setError(err.response?.data?.message || "Could not load this trip. Check that you have joined it and try again.");
    } finally {
      setIsLoading(false);
    }
  };

  const fetchMembers = async () => {
    try {
      const res = await api.get(`/trips/${id}/members`);
      setMembers(res.data.members || []);
    } catch (err) {
      console.error("Members fetch error:", err);
      setMembers([]);
    }
  };

  const handleDeleteTrip = () => setConfirmAction({
    title: "Delete this trip?",
    description: "This permanently removes the itinerary, group expenses, invitations, and trip members. This action cannot be undone.",
    confirmLabel: "Delete trip",
    run: async () => {
      await api.delete(`/trips/${id}`);
      navigate("/dashboard");
    },
  });

  const executeConfirm = async () => {
    if (!confirmAction || confirmBusy) return;
    setConfirmBusy(true);
    try {
      await confirmAction.run();
      setConfirmAction(null);
    } catch (err) {
      setConfirmAction({ ...confirmAction, error: err.response?.data?.message || "Could not complete this action. Please try again." });
    } finally { setConfirmBusy(false); }
  };

  // ==========================
  // Day CRUD
  // ==========================

  const handleCreateDay = async () => {
    if (!newDay.date) {
      return alert("Please select date.");
    }

    try {
      await api.post("/itineraries", {
        tripId: id,
        dayNumber: itinerary.length + 1,
        date: newDay.date,
        notes: newDay.notes
      });

      setShowAddDayModal(false);
      setNewDay({ date: "", notes: "" });
      fetchTripData();
    } catch (err) {
      alert(err.response?.data?.message || "Failed to create day.");
    }
  };

  const handleDeleteDay = (dayId) => setConfirmAction({
    title: "Delete this day?",
    description: "This also deletes every stop saved on this day.",
    confirmLabel: "Delete day",
    run: async () => {
      await api.delete(`/itineraries/${dayId}`);
      setActiveDay(1);
      await fetchTripData();
    },
  });

  // ==========================
  // Activity CRUD
  // ==========================



  const handleCreateActivity = async () => {
    if (!currentDayData) return;
    if (!newActivity.title) {
      return alert("Title is required.");
    }

    try {
      await api.post("/activities", {
        itineraryId: currentDayData._id,
        title: newActivity.title,
        description: newActivity.description,
        location: newActivity.location,
      });

      setShowActivityModal(false);
      setNewActivity({
        title: "",
        description: "",
        location: "",
      });
      fetchTripData();
    } catch (err) {
      alert(err.response?.data?.message || "Failed to add activity.");
    }
  };

  const handleDeleteActivity = (activityId, title) => setConfirmAction({
    title: "Remove this stop?",
    description: `${title || "This stop"} will be removed from the shared itinerary.`,
    confirmLabel: "Remove stop",
    run: async () => { await api.delete(`/activities/${activityId}`); await fetchTripData(); },
  });

  const handleToggleVisited = async (activity) => {
    setActionError("");
    try {
      const response = await api.patch(`/activities/${activity._id}/visited`, { isCompleted: !activity.isCompleted });
      const updated = response.data.activity;
      setItinerary((days) => days.map((day) => ({ ...day, activities: (day.activities || []).map((item) => String(item._id) === String(updated._id) ? updated : item) })));
    } catch (err) { setActionError(err.response?.data?.message || "Could not update this stop. Please try again."); }
  };

  // ==========================
  // Loading / Error states
  // ==========================

  if (isLoading) return <div className="td-status" role="status">Loading trip dashboard...</div>;
  if (error || !trip) return <div className="td-status" role="alert">{error || "Trip not found."} <Link to="/dashboard">All trips</Link></div>;

  return (
    <div className="trip-details-layout">
      <TripDashboardView trip={trip} id={id} itinerary={itinerary} members={members} userRole={userRole}
        activeTab={activeTab} setActiveTab={setActiveTab} activeDay={activeDay} setActiveDay={setActiveDay}
        onDeleteTrip={handleDeleteTrip} onAddDay={() => setShowAddDayModal(true)}
        onDeleteDay={handleDeleteDay} onAddActivity={() => setShowActivityModal(true)}
        onDeleteActivity={handleDeleteActivity}
        onToggleVisited={handleToggleVisited}
        actionError={actionError}
        onDayReplanned={(updatedDay) => setItinerary((current) => current.map((day) => String(day._id) === String(updatedDay._id) ? updatedDay : day))} />

      {/* ================= ADD DAY MODAL ================= */}
      {showAddDayModal && (
        <div className="modal-overlay">
          <div className="modal">
            <div className="modal-header">
              <h2>🗓️ Add Day</h2>
              <button
                className="close-btn"
                onClick={() => setShowAddDayModal(false)}
              >
                ✕
              </button>
            </div>

            <div className="modal-body">
              <label>Date</label>
              <input
                type="date"
                value={newDay.date}
                onChange={(e) =>
                  setNewDay({ ...newDay, date: e.target.value })
                }
              />

            </div>

            <div className="modal-actions">
              <button
                className="cancel-btn"
                onClick={() => setShowAddDayModal(false)}
              >
                Cancel
              </button>
              <button className="save-btn" onClick={handleCreateDay}>
                Create Day
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ================= ADD ACTIVITY MODAL ================= */}
      {showActivityModal && (
        <div className="modal-overlay">
          <div className="modal">
            <div className="modal-header">
              <h2>✨ Add Stop</h2>
              <button
                className="close-btn"
                onClick={() => setShowActivityModal(false)}
              >
                ✕
              </button>
            </div>

            <div className="modal-body">
              <label>Title</label>
              <input
                type="text"
                placeholder="Eiffel Tower"
                value={newActivity.title}
                onChange={(e) =>
                  setNewActivity({ ...newActivity, title: e.target.value })
                }
              />

              <label>Description</label>
              <textarea
                placeholder="Optional description..."
                value={newActivity.description}
                onChange={(e) =>
                  setNewActivity({
                    ...newActivity,
                    description: e.target.value
                  })
                }
              />

              <label>Location</label>
              <input
                type="text"
                placeholder="Eiffel Tower, Paris"
                value={newActivity.location}
                onChange={(e) =>
                  setNewActivity({ ...newActivity, location: e.target.value })
                }
              />

            </div>

            <div className="modal-actions">
              <button
                className="cancel-btn"
                onClick={() => setShowActivityModal(false)}
              >
                Cancel
              </button>
              <button className="save-btn" onClick={handleCreateActivity}>
                Add Stop
              </button>
            </div>
          </div>
        </div>
      )}
      {confirmAction && <div className="td-confirm-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !confirmBusy) setConfirmAction(null); }}>
        <section className="td-confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="td-confirm-title" aria-describedby="td-confirm-description">
          <button className="td-confirm-close" type="button" aria-label="Close confirmation" disabled={confirmBusy} onClick={() => setConfirmAction(null)}><X size={18} /></button>
          <span className="td-confirm-icon"><AlertTriangle size={22} /></span>
          <h2 id="td-confirm-title">{confirmAction.title}</h2><p id="td-confirm-description">{confirmAction.description}</p>
          {confirmAction.error && <p className="td-confirm-error" role="alert">{confirmAction.error}</p>}
          <div className="td-confirm-actions"><button type="button" disabled={confirmBusy} onClick={() => setConfirmAction(null)}>Cancel</button><button className="danger" type="button" disabled={confirmBusy} onClick={executeConfirm}>{confirmBusy ? "Working…" : confirmAction.confirmLabel}</button></div>
        </section>
      </div>}
    </div>
  );
}
