import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowRight, CalendarDays, Compass, LogOut, MapPin, Plus, Search, Users } from "lucide-react";
import api from "../api/axiosInstance";
import NotificationBell from "../components/NotificationBell";
import "./Dashboard.css";

function dateRange(start, end) {
  const format = (value) => new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  return `${format(start)} – ${format(end)}`;
}

export default function Dashboard() {
  const [trips, setTrips] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const navigate = useNavigate();
  const user = useMemo(() => {
    try { return JSON.parse(localStorage.getItem("user") || "{}"); }
    catch { return {}; }
  }, []);

  const fetchTrips = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await api.get("/trips");
      setTrips(response.data.trips || []);
    } catch (requestError) {
      setError(requestError.response?.data?.message || "Could not load your trips. Check your connection and try again.");
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { fetchTrips(); }, [fetchTrips]);

  const visibleTrips = trips.filter((trip) => `${trip.title} ${trip.origin} ${trip.destination}`.toLowerCase().includes(query.toLowerCase()));
  const logout = () => {
    localStorage.removeItem("token");
    localStorage.removeItem("user");
    navigate("/login");
  };

  return <div className="trips-home">
    <header className="trips-topbar">
      <Link to="/dashboard" className="trips-brand"><span><Compass size={20} /></span> TripMitra</Link>
      <div className="trips-account"><NotificationBell /><span className="trips-user">{user.name || "Traveler"}</span><button type="button" onClick={logout}><LogOut size={16} /> Sign out</button></div>
    </header>
    <main className="trips-main">
      <section className="trips-welcome">
        <div><span className="trips-eyebrow">YOUR TRAVEL SPACE</span><h1>Your trips, together.</h1><p>Plan the stops, keep your group in sync, and track shared expenses.</p></div>
        <Link to="/create-trip" className="trips-create"><Plus size={18} /> Create a trip</Link>
      </section>
      <section className="trips-toolbar"><div><h2>All trips</h2><span>{trips.length} {trips.length === 1 ? "trip" : "trips"}</span></div>
        {trips.length > 0 && <label className="trips-search"><Search size={17} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find a trip" aria-label="Find a trip" /></label>}
      </section>
      {error && <div className="trips-error" role="alert"><p>{error}</p><button type="button" onClick={fetchTrips}>Try again</button></div>}
      {loading ? <div className="trips-loading" role="status">Loading your trips…</div> : !trips.length ? <section className="trips-empty"><span><Compass size={26} /></span><h3>Your next trip starts here</h3><p>Create a trip, invite your group, and build a shared plan.</p><Link to="/create-trip" className="trips-create"><Plus size={17} /> Create your first trip</Link></section> : !visibleTrips.length ? <div className="trips-no-results">No trips match “{query}”.</div> : <section className="trips-grid" aria-label="Your trips">
        {visibleTrips.map((trip) => {
          const isOwner = String(trip.owner?._id || trip.owner) === String(user.id || user._id);
          const days = Math.max(1, Math.round((new Date(trip.endDate) - new Date(trip.startDate)) / 86400000) + 1);
          return <article className="trips-card" key={trip._id}>
            <div className="trips-card-art"><span className="trips-card-type">{trip.tripType || "Trip"}</span><span className={`trips-role ${isOwner ? "owner" : "member"}`}>{isOwner ? "Organizer" : "Member"}</span><span className="trips-art-mark"><Compass size={34} /></span></div>
            <div className="trips-card-body"><h3>{trip.title || `${trip.destination} trip`}</h3><p className="trips-card-route"><MapPin size={15} />{trip.origin}<ArrowRight size={14} />{trip.destination}</p>
              <div className="trips-card-meta"><span><CalendarDays size={15} />{dateRange(trip.startDate, trip.endDate)}</span><span><Users size={15} />{days} {days === 1 ? "day" : "days"}</span></div>
            </div>
            <Link className="trips-open" to={`/trip/${trip._id}`}>Open trip <ArrowRight size={16} /></Link>
          </article>;
        })}
      </section>}
    </main>
  </div>;
}
