import { lazy, Suspense, useEffect, useState } from "react";
import { ArrowLeft, CalendarDays, Check, CheckCircle2, Compass, MapPin, Plus, Route, Trash2, RefreshCw, Eye } from "lucide-react";
import { Link } from "react-router-dom";
import { replanDayRoute } from "../../api/plannerApi";
import TripTabs from "./TripTabs";
import TripOverview, { formatTripDate } from "./TripOverview";
import TripDashboardMapArt from "./TripDashboardMapArt";
import TripMembers from "./TripMembers";
const TripMap = lazy(() => import("../../pages/TripMap"));
const TripExpenses = lazy(() => import("./TripExpenses/TripExpenses"));

function DayRouteControls({ tripId, trip, day, onDayReplanned, routeOnly = false }) {
  const defaultAddress = day?.startLocation?.address || trip.accommodationLocation?.address || trip.destination || "";
  const [address, setAddress] = useState(defaultAddress);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  useEffect(() => { setAddress(defaultAddress); setError(""); setNotice(""); }, [day?._id, defaultAddress]);
  const replan = async () => {
    if (!address.trim() || busy) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const { data } = await replanDayRoute(tripId, day.dayNumber, address.trim());
      onDayReplanned?.(data.day);
      setNotice("This day was re-routed from the selected address.");
    } catch (requestError) {
      setError(requestError.response?.data?.message || (routeOnly ? "Could not re-route these stops. The saved route was left unchanged." : "Could not re-route this day. Its saved itinerary was left unchanged."));
    } finally { setBusy(false); }
  };
  return <div className="td-day-route-controls">
    <label>{routeOnly ? "Start route from" : "Start this day from"}<input value={address} onChange={(event) => setAddress(event.target.value)} placeholder="Enter an address in the destination" /></label>
    <button type="button" className="td-secondary" disabled={busy || !address.trim()} onClick={replan}><RefreshCw size={15} />{busy ? "Re-routing…" : routeOnly ? "Re-route stops" : "Re-route this day"}</button>
    {day?.routeProvider === "geoapify" && <span className="td-day-route-metrics">{Number(day.distanceKm || 0).toFixed(2)} km road distance</span>}
    {day?.routeProvider === "static_pune_demo" && <span className="td-day-route-metrics">Approx. {Number(day.distanceKm || 0).toFixed(2)} km · Pune demo estimate</span>}
    {day?.routeProvider === "tripmitra_haversine_estimate" && <span className="td-day-route-metrics">Approx. {Number(day.distanceKm || 0).toFixed(2)} km · straight-line fallback, not road distance</span>}
    {notice && <p className="td-day-route-notice" role="status">{notice}</p>}
    {error && <p className="td-day-route-error" role="alert">{error}</p>}
  </div>;
}

export default function TripDashboardView({
  trip, id, itinerary, members, userRole, activeTab, setActiveTab, activeDay, setActiveDay,
  onDeleteTrip, onAddDay, onDeleteDay, onAddActivity, onDeleteActivity, onDayReplanned, onToggleVisited, actionError,
}) {
  const [showVisited, setShowVisited] = useState(false);
  const routeOnly = Boolean(trip.tripSummary?.routeOnly);
  const stops = itinerary.reduce((count, day) => count + (day.activities?.length || 0), 0);
  const currentDay = itinerary.find((day) => day.dayNumber === activeDay);
  const currentActivities = currentDay?.activities || [];
  const visitedCount = currentActivities.filter((activity) => activity.isCompleted).length;
  const visibleActivities = currentActivities.filter((activity) => showVisited || !activity.isCompleted);
  const dayQuality = trip.tripSummary?.qualityDiagnostics?.days?.find(
    (day) => Number(day.dayNumber) === Number(activeDay)
  );
  const navigate = (tab, day) => {
    if (day != null) setActiveDay(day);
    setActiveTab(tab);
  };
  return <div className="td-shell">
    <header className="td-topbar">
      <Link className="td-brand" to="/dashboard"><span><Compass size={22} /></span> TripMitra</Link>
      <Link className="td-back" to="/dashboard"><ArrowLeft size={16} /> All trips</Link>
    </header>
    <section className="td-hero">
      <TripDashboardMapArt />
      <div className="td-hero-copy">
        <div className="td-hero-eyebrow"><Route size={14} /> Trip dashboard</div>
        <h1>{trip.destination}</h1>
        <p className="td-route-line"><MapPin size={17} /> <span>{trip.origin} to {trip.destination}</span></p>
        <div className="td-hero-pills">
          <span><CalendarDays size={15} /> {formatTripDate(trip.startDate, { day: "numeric", month: "short" })} – {formatTripDate(trip.endDate)}</span>
          <span><Compass size={15} /> {trip.tripType || "Trip"}</span>
          <span><Check size={15} /> {userRole}</span>
        </div>
      </div>
      {userRole === "owner" && <button type="button" className="td-delete-trip" onClick={onDeleteTrip}><Trash2 size={15} /> Delete trip</button>}
    </section>
    <TripTabs activeTab={activeTab} setActiveTab={setActiveTab} />
    <div className="td-content">
      {activeTab === "overview" && <TripOverview trip={trip} itinerary={itinerary} members={members} userRole={userRole} onNavigate={navigate} />}
      {activeTab === "planner" && itinerary.length > 0 && <div className="td-planner">
        <div className="td-section-title">
          <div><span className="td-kicker">{routeOnly ? "SIGHTSEEING ROUTE" : "DAY BY DAY"}</span><h2>{routeOnly ? "Ordered places" : "Itinerary"}</h2></div>
          {!routeOnly && userRole === "owner" && <button className="td-primary" onClick={onAddDay}><Plus size={17} /> Add day</button>}
        </div>
        {trip.tripSummary?.hotelAnchored && <p className="td-muted">{routeOnly ? "The route starts from your saved accommodation." : "Each day starts from your saved accommodation address. You can change a day’s start and re-route it below."}</p>}
        {!routeOnly && Boolean(trip.tripSummary?.unscheduledPlaceNames?.length) && <p className="td-muted">Could not fit within the available days or opening windows. {trip.tripSummary.unscheduledPlaceNames.join(", ")}</p>}
        {Boolean(trip.tripSummary?.qualityDiagnostics?.placeWarnings?.length) && <div className="td-muted"><strong>Check selected places before visiting</strong><ul>{trip.tripSummary.qualityDiagnostics.placeWarnings.map((warning, index) => <li key={warning.name + index}>{warning.name}: {warning.reason}</li>)}</ul></div>}
        <div className={"td-planner-grid" + (routeOnly ? " is-route-only" : "")}>
          {!routeOnly && <aside className="td-panel td-day-list">
            <h3>Trip days</h3>
            {!itinerary.length && <p className="td-muted">No days planned yet.</p>}
            {itinerary.map((day) => <div key={day._id} className={"td-day-item" + (activeDay === day.dayNumber ? " is-active" : "")}>
              <button className="td-day-button" onClick={() => setActiveDay(day.dayNumber)} aria-pressed={activeDay === day.dayNumber}>
                <span className="td-day-number">{day.dayNumber}</span>
                <span><strong>Day {day.dayNumber}</strong><small>{formatTripDate(day.date, { weekday: "short", day: "numeric", month: "short" })}</small></span>
              </button>
              {userRole === "owner" && <button className="td-icon-delete" aria-label={"Delete day " + day.dayNumber} onClick={() => onDeleteDay(day._id)}><Trash2 size={15} /></button>}
            </div>)}
          </aside>}
          <section className="td-panel td-timeline-panel">
            <div className="td-panel-heading">
              <div><span className="td-kicker">{routeOnly ? "VISIT ORDER" : "SCHEDULE"}</span><h3>{routeOnly ? "Your route" : currentDay ? "Day " + currentDay.dayNumber : "Your schedule"}</h3></div>
              <div className="td-stop-actions">{visitedCount > 0 && <button className="td-secondary" type="button" onClick={() => setShowVisited((value) => !value)}><Eye size={15} />{showVisited ? "Hide visited" : `Visited (${visitedCount})`}</button>}{currentDay && userRole === "owner" && <button className="td-secondary" onClick={onAddActivity}><Plus size={16} /> Add stop</button>}</div>
            </div>
            {actionError && <p className="td-day-route-error" role="alert">{actionError}</p>}
            {currentDay && <DayRouteControls key={currentDay._id} tripId={id} trip={trip} day={currentDay} onDayReplanned={onDayReplanned} routeOnly={routeOnly} />}
            {Boolean(dayQuality?.longLegs?.length) && <p className="td-muted">Long local travel legs: {dayQuality.longLegs.map((leg) => leg.from + " → " + leg.to + " (" + leg.km + " km)").join("; ")}</p>}
            {!currentDay?.activities?.length ? <div className="td-map-empty"><Route size={28} /><p>{routeOnly ? "No places in this route yet." : "No stops scheduled for this day."}</p></div> : !visibleActivities.length ? <div className="td-map-empty"><CheckCircle2 size={28} /><p>{routeOnly ? "All route stops are marked visited." : "All stops for this day are marked visited."}</p><button type="button" className="td-secondary" onClick={() => setShowVisited(true)}>Review visited stops</button></div> :
              <div className="td-timeline">
                {visibleActivities.map((activity, index) => <article className={"td-stop" + (activity.isCompleted ? " is-visited" : "")} key={activity._id}>
                  <span className="td-stop-number">{index + 1}</span>
                  <div className="td-stop-body">
                    <div className="td-stop-heading"><h4>{activity.title}</h4>
                      <div className="td-stop-actions"><button type="button" className={"td-visited-button" + (activity.isCompleted ? " done" : "")} onClick={() => onToggleVisited(activity)}><CheckCircle2 size={15} />{activity.isCompleted ? "Visited" : "Mark visited"}</button>{userRole === "owner" && <button className="td-icon-delete" aria-label={"Remove " + activity.title} onClick={() => onDeleteActivity(activity._id, activity.title)}><Trash2 size={15} /></button>}</div>
                    </div>
                    {activity.location && <p><MapPin size={15} /> {activity.location}</p>}
                    {activity.description && !/^(?:Optimized visit: \d+ min\.\s*)?Category:/i.test(activity.description.trim()) && <p className="td-stop-description">{activity.description.replace(/^Optimized visit: \d+ min\.\s*/i, "")}</p>}
                    {Number(activity.legDistanceKm) > 0 && <div className="td-stop-meta"><span><Route size={14} /> {Number(activity.legDistanceKm).toFixed(2)} km {currentDay.routeProvider === "geoapify" ? "road distance from previous stop" : currentDay.routeProvider === "tripmitra_haversine_estimate" ? "straight-line estimate from previous stop" : "estimated distance from previous stop"}</span></div>}
                  </div>
                </article>)}
              </div>}
          </section>
        </div>
        {stops > 0 && <section className="td-panel td-map-panel"><div className="td-panel-heading"><div><span className="td-kicker">ROUTE</span><h3>Trip map</h3></div></div><Suspense fallback={<p className="td-muted">Loading map…</p>}><TripMap days={itinerary} /></Suspense></section>}
      </div>}
      {activeTab === "planner" && !itinerary.length && <div className="td-planner"><section className="td-panel td-route-start-empty"><Route size={27} /><span className="td-kicker">START WITH SUGGESTED PLACES</span><h2>Build an ordered route</h2><p>Choose the places your group wants to visit and TripMitra will order those stops into one route.</p><Link className="td-primary" to={`/trip/${id}/recommendations`}>See suggested places</Link></section></div>}
      {activeTab === "members" && <div className="td-subview"><TripMembers tripId={id} userRole={userRole} /></div>}
      {activeTab === "expenses" && <div className="td-subview"><Suspense fallback={<p className="td-muted">Loading group expenses…</p>}><TripExpenses tripId={id} members={members} /></Suspense></div>}
    </div>
  </div>;
}

