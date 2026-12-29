import { lazy, Suspense } from "react";
import { ArrowRight, CalendarDays, Compass, MapPin, Route, Users } from "lucide-react";
const TripMap = lazy(() => import("../../pages/TripMap"));

export function formatTripDate(value, options = { day: "numeric", month: "short", year: "numeric" }) {
  const date = new Date(value);
  return value && !Number.isNaN(date.getTime()) ? date.toLocaleDateString("en-GB", options) : "Date unavailable";
}

export function tripDuration(trip) {
  const start = Date.parse(trip.startDate);
  const end = Date.parse(trip.endDate);
  return Number.isFinite(start) && Number.isFinite(end) ? Math.max(1, Math.round((end - start) / 86400000) + 1) : 0;
}

export default function TripOverview({ trip, itinerary, members, userRole, onNavigate }) {
  const routeOnly = Boolean(trip.tripSummary?.routeOnly);
  const stops = itinerary.reduce((count, day) => count + (day.activities?.length || 0), 0);
  const stats = [
    { label: "Trip duration", value: tripDuration(trip) + " days", icon: CalendarDays },
    { label: "Planned stops", value: stops, icon: Route },
    { label: "Trip members", value: members.length, icon: Users },
  ];
  return <div className="td-overview">
    <div className="td-section-title">
      <div><span className="td-kicker">TRIP SNAPSHOT</span><h2>Overview</h2></div>
      <button className="td-primary" onClick={() => onNavigate("planner")}>{itinerary.length ? "View itinerary" : "Build itinerary"} <ArrowRight size={17} /></button>
    </div>
    <div className="td-stats">
      {stats.map(({ label, value, icon: Icon }) => <div className="td-stat" key={label}>
        <span className="td-stat-icon"><Icon size={21} /></span>
        <div><span>{label}</span><strong>{value}</strong></div>
      </div>)}
    </div>
    <div className="td-overview-grid">
      <section className="td-panel td-map-panel">
        <div className="td-panel-heading"><div><span className="td-kicker">ROUTE</span><h3>Trip map</h3></div><MapPin size={21} /></div>
        {stops ? <Suspense fallback={<p className="td-muted">Loading map…</p>}><TripMap days={itinerary} /></Suspense> : <div className="td-map-empty"><Compass size={30} /><p>Your ordered route will appear after you choose places.</p><button className="td-secondary" onClick={() => onNavigate("planner")}>See suggested places</button></div>}
      </section>
      <section className="td-panel td-details-panel">
        <div className="td-panel-heading"><div><span className="td-kicker">DETAILS</span><h3>Trip preferences</h3></div><Compass size={21} /></div>
        <dl>
          <div><dt>Starting point</dt><dd>{trip.origin}</dd></div>
          <div><dt>Destination</dt><dd>{trip.destination}</dd></div>
          <div><dt>Trip type</dt><dd>{trip.tripType || "Not specified"}</dd></div>
          <div><dt>Travel pace</dt><dd>{trip.travelStyle || "Not specified"}</dd></div>
          <div><dt>Transport</dt><dd>{trip.transportPreference || "Not specified"}</dd></div>
          <div><dt>Your role</dt><dd>{userRole}</dd></div>
        </dl>
        <button className="td-secondary" onClick={() => onNavigate("members")}><Users size={16} /> View members</button>
      </section>
    </div>
    {itinerary.length > 0 && <section className="td-panel td-days-preview">
      <div className="td-panel-heading"><div><span className="td-kicker">{routeOnly ? "VISIT ORDER" : "ITINERARY"}</span><h3>{routeOnly ? "One sightseeing route" : "Planned days"}</h3></div></div>
      <div className="td-preview-grid">{itinerary.map((day) => <button key={day._id} onClick={() => onNavigate("planner", day.dayNumber)}>
        <span>{routeOnly ? "Ordered route" : "Day " + day.dayNumber}</span><strong>{day.activities?.length || 0} places</strong>
        <small>{routeOnly ? "Reorder stops any time" : formatTripDate(day.date, { day: "numeric", month: "short" })}</small><ArrowRight size={16} />
      </button>)}</div>
    </section>}
  </div>;
}
