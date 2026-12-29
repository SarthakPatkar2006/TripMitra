import { useEffect, useMemo, useState } from "react";
import {
  ArrowRight, Check, Compass, MapPin, Search, SlidersHorizontal,
  Sparkles, X, Route, CalendarDays,
} from "lucide-react";
import api from "../../api/axiosInstance";
import beach from "../planner/images/beach.jpg";
import museum from "../planner/images/museum.jpg";
import park from "../planner/images/park.jpg";
import temple from "../planner/images/temple.jpg";
import waterfall from "../planner/images/waterfall.jpg";
import "./TripRecommendations.css";

function categoryImage(place) {
  const text = [place.name, place.category, ...(place.categories || [])].join(" ").toLowerCase();
  if (/beach|coast|sea|marina/.test(text)) return beach;
  if (/temple|worship|church|mosque|shrine|fort|heritage|castle|historic/.test(text)) return temple;
  if (/museum|gallery|library|art/.test(text)) return museum;
  if (/waterfall|water|mountain|forest|cave|climb|trail/.test(text)) return waterfall;
  return park;
}

function MapArtwork() {
  const contours = Array.from({ length: 19 }, (_, i) => {
    const points = Array.from({ length: 121 }, (_, j) => {
      const x = j * 5;
      const y = 8 + i * 12 + 17 * Math.sin(x / 66 + i * 0.16)
        + 9 * Math.sin(x / 29 - i * 0.13) + 12 * Math.cos(x / 110 + i * 0.2);
      return (j ? "L" : "M") + x.toFixed(1) + " " + y.toFixed(1);
    });
    return <path key={i} d={points.join(" ")} />;
  });
  return (
    <svg className="tm-map-art" viewBox="0 0 600 250" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <pattern id="tm-map-grid" width="32" height="32" patternUnits="userSpaceOnUse">
          <path d="M32 0H0V32" fill="none" stroke="#a3d8c7" strokeOpacity=".12" />
        </pattern>
        <linearGradient id="tm-route-stroke" x1="0" x2="1">
          <stop stopColor="#a5e6c6" /><stop offset="1" stopColor="#f3c784" />
        </linearGradient>
      </defs>
      <rect width="600" height="250" fill="url(#tm-map-grid)" />
      <g fill="none" stroke="#a4d9c7" strokeOpacity=".22" strokeWidth="1">{contours}</g>
      <path d="M96 190 C145 190 153 142 207 149 S277 171 310 116 S369 80 404 95 S469 56 513 47"
        fill="none" stroke="#092d2a" strokeWidth="8" strokeLinecap="round" />
      <path d="M96 190 C145 190 153 142 207 149 S277 171 310 116 S369 80 404 95 S469 56 513 47"
        fill="none" stroke="url(#tm-route-stroke)" strokeWidth="3" strokeDasharray="5 7" strokeLinecap="round" />
      {[[96, 190], [207, 149], [310, 116], [404, 95], [513, 47]].map(([x, y], i) => (
        <g key={x}>
          <circle cx={x} cy={y} r={i === 4 ? 19 : 11} fill="#a7e6c6" opacity=".18" />
          <circle cx={x} cy={y} r={i === 4 ? 10 : 6} fill={i === 4 ? "#f2c486" : "#b3ebd2"} stroke="#123e38" strokeWidth="2" />
          {i === 4 && <circle cx={x} cy={y} r="3" fill="#24483e" />}
        </g>
      ))}
    </svg>
  );
}

export default function TripRecommendations({ trip, hasItinerary, onGenerated }) {
  const [places, setPlaces] = useState([]);
  const [selected, setSelected] = useState([]);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [sort, setSort] = useState("recommended");
  const [attempt, setAttempt] = useState(0);
  const [confirmReplace, setConfirmReplace] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    setSelected([]);
    setQuery("");
    setFilter("all");
    api.get("/planner/" + trip._id + "/recommendations")
      .then(({ data }) => { if (!cancelled) setPlaces(Array.isArray(data.recommendations) ? data.recommendations : []); })
      .catch((err) => {
        if (!cancelled) {
          setPlaces([]);
          setError(err.response?.data?.message || "Could not load recommendations.");
        }
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [trip._id, attempt]);

  const visible = useMemo(() => {
    const search = query.trim().toLowerCase();
    const result = places.map((place, index) => ({ place, index })).filter(({ place, index }) =>
      (filter === "all" || selected.includes(index)) &&
      (!search || [place.name, place.formatted, place.category, ...(place.categories || [])].join(" ").toLowerCase().includes(search)));
    if (sort === "distance") result.sort((a, b) => (a.place.distanceFromDestinationKm ?? Infinity) - (b.place.distanceFromDestinationKm ?? Infinity));
    if (sort === "name") result.sort((a, b) => a.place.name.localeCompare(b.place.name));
    return result;
  }, [places, selected, query, filter, sort]);

  const toggle = (index) => {
    const isSelected = selected.includes(index);
    if (!isSelected && selected.length >= 40) {
      setError("Choose up to 40 places for one itinerary.");
      return;
    }
    setError("");
    setSelected((current) => isSelected
      ? current.filter((item) => item !== index)
      : [...current, index]);
  };

  const generate = async () => {
    if (!selected.length || generating) return;
    if (hasItinerary && !confirmReplace) { setConfirmReplace(true); return; }
    setConfirmReplace(false);
    setGenerating(true);
    setError("");
    try {
      await api.post(`/planner/${trip._id}/generate-itinerary`, {
        selectedPlaces: selected.map((index) => ({
          ...places[index],
        })),
      });
      await onGenerated();
    } catch (err) {
      setError(err.response?.data?.message || "Could not build the ordered route.");
    } finally {
      setGenerating(false);
    }
  };

  return (
    <section className="tm-discovery">
      <div className="tm-discovery-hero">
        <MapArtwork />
        <div className="tm-hero-content">
          <div className="tm-eyebrow"><Compass size={15} /> Suggested places, then your route</div>
          <h1>Explore {trip.destination}</h1>
          <p>Review places matched to your trip details, choose the ones your group wants, then build one ordered sightseeing route.</p>
          <div className="tm-trip-pills">
            <span><Compass size={15} /> {trip.tripType || "Travel"}</span>
            <span><CalendarDays size={15} /> {trip.endDate ? `${Math.ceil((new Date(trip.endDate) - new Date(trip.startDate)) / 86400000) + 1} days` : "Trip dates"}</span>
            <span>{trip.travelStyle || "balanced"} pace</span>
          </div>
        </div>
      </div>

      <div className="tm-section-heading">
        <div><div className="tm-kicker">YOUR DESTINATION</div><h2>Places to explore</h2></div>
        {!loading && <span className="tm-result-count">{places.length} places found</span>}
      </div>
      <div className="tm-discovery-tools">
        <div className="tm-filter-tabs" aria-label="Filter places">
          <button type="button" className={filter === "all" ? "is-active" : ""} aria-pressed={filter === "all"} onClick={() => setFilter("all")}>All places</button>
          <button type="button" className={filter === "selected" ? "is-active" : ""} aria-pressed={filter === "selected"} onClick={() => setFilter("selected")}>Selected <span>{selected.length}</span></button>
        </div>
        <div className="tm-search-sort">
          <label className="tm-search"><Search size={18} /><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search places" aria-label="Search places" />
            {query && <button type="button" onClick={() => setQuery("")} aria-label="Clear search"><X size={15} /></button>}
          </label>
          <label className="tm-sort"><SlidersHorizontal size={17} /><select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort places">
            <option value="recommended">Suggested order</option><option value="distance">Nearest first</option><option value="name">Name</option>
          </select></label>
        </div>
      </div>
      {error && <div className="tm-notice" role="alert">{error} <button type="button" onClick={() => setAttempt((n) => n + 1)}>Reload places</button></div>}
      {loading ? <div className="tm-place-grid" aria-label="Loading recommendations" aria-busy="true">
        {Array.from({ length: 6 }, (_, i) => <div key={i} className="tm-skeleton" />)}
      </div> : !visible.length ? <div className="tm-empty"><Compass size={30} /><h3>No places to show</h3>
        <p>{query || filter === "selected" ? "Try another search or switch to all places." : "No matching places were returned for this destination."}</p>
        {(query || filter === "selected") && <button type="button" onClick={() => { setQuery(""); setFilter("all"); }}>Show all places</button>}
      </div> : <div className="tm-place-grid">
        {visible.map(({ place, index }) => {
          const active = selected.includes(index);
          return <article key={index} className={"tm-place-card" + (active ? " is-selected" : "")}>
            <div className="tm-card-image">
              <img src={categoryImage(place)} alt="" loading="lazy" />
              <div className="tm-image-shade" />
              {index === 0 && <span className="tm-match"><Sparkles size={13} /> Suggested</span>}
              {place.sourceLabel && <span className="tm-source-pill">{place.sourceLabel}</span>}
              <button type="button" className="tm-select-circle" aria-label={(active ? "Remove " : "Select ") + place.name}
                aria-pressed={active} onClick={() => toggle(index)}>{active ? <Check size={19} /> : <span>+</span>}</button>
              <span className="tm-image-label">Category illustration</span>
            </div>
            <div className="tm-card-body">
              <h3>{place.name}</h3>
              <p className="tm-location"><MapPin size={15} /><span>{place.formatted || trip.destination}</span></p>
              <button type="button" className="tm-card-select" aria-pressed={active} onClick={() => toggle(index)}>
                {active ? <><Check size={16} /> Selected</> : <>Select place <ArrowRight size={16} /></>}
              </button>
            </div>
          </article>;
        })}
      </div>}
      <div className="tm-action-dock">
        <div className="tm-dock-summary"><div className="tm-dock-icon"><Route size={21} /></div>
          <div><strong>{selected.length} {selected.length === 1 ? "place" : "places"} selected</strong>
            <p>{selected.length ? "Your selected places will be ordered into one sightseeing route" : "Choose places to build your route"}</p></div>
        </div>
        <button type="button" className="tm-generate" disabled={!selected.length || generating} onClick={generate}>
          {generating ? "Ordering stops…" : "Build ordered route"} <ArrowRight size={18} />
        </button>
      </div>
      {confirmReplace && <div className="tm-replace-confirm" role="alertdialog" aria-modal="true" aria-label="Replace itinerary">
        <div><strong>Replace the current route?</strong><p>This will reorder the stops using the places selected above.</p></div>
        <button type="button" className="tm-replace-cancel" onClick={() => setConfirmReplace(false)}>Keep current plan</button>
        <button type="button" className="tm-replace-continue" disabled={generating} onClick={generate}>{generating ? "Ordering…" : "Replace route"}</button>
      </div>}
      <p className="tm-planner-note">{/\bpune\b/i.test(trip.destination || "")
        ? "Pune demo uses fixed place suggestions and static local distance estimates. These are not live road distances or traffic times."
        : "TripMitra orders your selected places with Geoapify road distances. Travel times do not include live traffic."}</p>
    </section>
  );
}
