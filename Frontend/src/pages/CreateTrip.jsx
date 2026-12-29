import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  ArrowLeft, ArrowRight, Backpack, CalendarDays, Check, Church, Compass, Footprints,
  Gem, Heart, IndianRupee, Landmark, MapPin, Mountain, Route, SlidersHorizontal, Sparkles,
  Trees, Users, UtensilsCrossed, Waves,
} from "lucide-react";
import api from "../api/axiosInstance";
import "./CreateTrip.css";

const types = [
  ["historical", "Historical", Landmark], ["adventure", "Adventure", Mountain],
  ["nature", "Nature", Trees], ["beach", "Beach", Waves], ["religious", "Religious", Church],
  ["food", "Food", UtensilsCrossed], ["wildlife", "Wildlife", Footprints],
  ["romantic", "Romantic", Heart], ["family", "Family", Users], ["luxury", "Luxury", Gem],
  ["solo", "Solo", Backpack], ["mix", "Mix of everything", Sparkles],
];
const steps = ["Route & dates", "Preferences", "Review"];
function localToday() {
  const d = new Date();
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
}
function duration(start, end) {
  return start && end ? Math.round((Date.parse(end) - Date.parse(start)) / 86400000) + 1 : 0;
}
function dateLabel(value) {
  return value ? new Date(value + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "—";
}

export default function CreateTrip() {
  const navigate = useNavigate();
  const [data, setData] = useState({ origin: "Mumbai", destination: "Pune", startDate: "", endDate: "",
    budget: "", tripType: "historical", travelStyle: "balanced", accommodationAddress: "",
    numberOfTravelers: 1, localMode: "drive" });
  const [step, setStep] = useState(0);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const update = (key, value) => {
    setData((old) => ({ ...old, [key]: value }));
    setErrors((old) => ({ ...old, [key]: undefined }));
  };
  const validate = (section) => {
    const next = {};
    if (section === 0) {
      if (!data.origin.trim()) next.origin = "Enter a starting point.";
      if (!data.destination.trim()) next.destination = "Enter a destination.";
      else if (data.destination.trim().toLowerCase() === data.origin.trim().toLowerCase()) next.destination = "Choose a different destination.";
      if (!data.startDate || data.startDate < localToday()) next.startDate = "Choose today or a future date.";
      if (!data.endDate || data.endDate < data.startDate) next.endDate = "Choose an end date on or after the start.";
      else if (duration(data.startDate, data.endDate) > 30) next.endDate = "Trips can be up to 30 days.";
    } else if (section === 1) {
      if (!Number.isFinite(Number(data.budget)) || Number(data.budget) <= 0) next.budget = "Enter a positive shared expense limit.";
      if (!Number.isInteger(Number(data.numberOfTravelers)) || Number(data.numberOfTravelers) < 1 || Number(data.numberOfTravelers) > 100)
        next.numberOfTravelers = "Enter a group size from 1 to 100.";
    }
    setErrors(next);
    return !Object.keys(next).length;
  };
  const submit = async (event) => {
    event.preventDefault();
    if (busy) return;
    setMessage("");
    if (step < 2) {
      if (validate(step)) setStep(step + 1);
      return;
    }
    for (const section of [0, 1]) {
      if (!validate(section)) { setStep(section); return; }
    }
    setBusy(true);
    try {
      const response = await api.post("/trips", { ...data, origin: data.origin.trim(),
        destination: data.destination.trim(), budget: Number(data.budget) });
      navigate("/trip/" + response.data.trip._id + "/recommendations");
    } catch (err) {
      setMessage(err.response?.data?.message || "Could not create your trip. Please try again.");
    } finally { setBusy(false); }
  };
  const field = (key, label, Icon, type, placeholder, min) => <div className="ct-field">
    <label htmlFor={key}>{label}</label>
    <div className={"ct-input-wrap" + (errors[key] ? " has-error" : "")}>
      <Icon size={18} aria-hidden="true" />
      <input id={key} type={type} value={data[key]} min={min} placeholder={placeholder}
        aria-invalid={Boolean(errors[key])} aria-describedby={errors[key] ? key + "-error" : undefined}
        onChange={(event) => update(key, event.target.value)} />
    </div>
    {errors[key] && <small id={key + "-error"} className="ct-error">{errors[key]}</small>}
  </div>;
  return <div className="ct-page">
    <header className="ct-topbar">
      <Link className="ct-brand" to="/"><span><Compass size={22} /></span>TripMitra</Link>
      <Link className="ct-back-link" to="/dashboard"><ArrowLeft size={16} /> All trips</Link>
    </header>
    <main className="ct-layout">
      <aside className="ct-sidebar">
        <div className="ct-sidebar-pattern" aria-hidden="true" />
        <div className="ct-sidebar-content">
          <div className="ct-side-tag"><Route size={15} /> Trip planner</div>
          <h1>Plan your next journey.</h1>
          <p>Tell us the essentials. We’ll find places to explore and help you build your itinerary.</p>
          <ol className="ct-steps">{steps.map((name, index) => <li key={name} className={index === step ? "current" : index < step ? "done" : ""}>
            <span>{index < step ? <Check size={17} /> : "0" + (index + 1)}</span>
            <div><strong>{name}</strong><small>{index === step ? "In progress" : index < step ? "Complete" : "Upcoming"}</small></div>
          </li>)}</ol>
        </div>
      </aside>
      <section className="ct-form-panel">
        <div className="ct-progress" aria-label={"Step " + (step + 1) + " of 3"}>{steps.map((name, index) => <span key={name} className={index <= step ? "filled" : ""} />)}</div>
        <div className="ct-heading"><span>STEP 0{step + 1} / 03</span>
          <h2>{["Where are you heading?", "Set your preferences", "Review your trip"][step]}</h2>
          <p>{["Add your route and travel dates.", "Choose a travel pace and set a shared expense limit.", "Check your details before exploring recommended places."][step]}</p>
        </div>
        <form onSubmit={submit} noValidate>
          {step === 0 && <div className="ct-fields-grid">
            {field("origin", "Starting point", MapPin, "text", "e.g. Mumbai")}
            {field("destination", "Destination", MapPin, "text", "e.g. Pune")}
            {field("startDate", "Start date", CalendarDays, "date", "", localToday())}
            {field("endDate", "End date", CalendarDays, "date", "", data.startDate || localToday())}
            {field("accommodationAddress", "Accommodation address (optional)", MapPin, "text", "Specific hotel or address")}
          </div>}
          {step === 1 && <div className="ct-preferences">
            <fieldset className="ct-type-field"><legend>Trip type</legend>
              <div className="ct-type-grid">{types.map(([value, label, Icon]) => <button type="button" key={value}
                className={data.tripType === value ? "selected" : ""} aria-pressed={data.tripType === value}
                onClick={() => update("tripType", value)}><Icon size={19} />{label}</button>)}</div>
            </fieldset>
            <div className="ct-fields-grid">
              {field("budget", "Shared expense limit (₹)", IndianRupee, "number", "e.g. 50000", 1)}
              {field("numberOfTravelers", "Number of travelers", Users, "number", "1", 1)}
              <div className="ct-field"><label htmlFor="localMode">Local travel</label>
                <div className="ct-input-wrap"><Route size={18} /><select id="localMode" value={data.localMode} onChange={(e) => update("localMode", e.target.value)}>
                  <option value="drive">Driving</option><option value="walk">Walking</option><option value="bicycle">Cycling</option>
                </select></div>
              </div>
              <div className="ct-field"><label htmlFor="travelStyle">Travel pace</label>
                <div className="ct-input-wrap"><SlidersHorizontal size={18} /><select id="travelStyle" value={data.travelStyle} onChange={(e) => update("travelStyle", e.target.value)}>
                  <option value="relaxed">Relaxed</option><option value="balanced">Balanced</option><option value="packed">Packed</option>
                </select></div>
              </div>
            </div>
          </div>}
          {step === 2 && <div className="ct-review">
            <div className="ct-review-route"><Route size={21} /><strong>{data.origin} → {data.destination}</strong></div>
            <dl><div><dt>Dates</dt><dd>{dateLabel(data.startDate)} – {dateLabel(data.endDate)}</dd></div>
              <div><dt>Duration</dt><dd>{duration(data.startDate, data.endDate)} days</dd></div>
              <div><dt>Expense limit</dt><dd>₹{Number(data.budget).toLocaleString("en-IN")}</dd></div>
              <div><dt>Travelers</dt><dd>{data.numberOfTravelers}</dd></div>
              <div><dt>Local travel</dt><dd>{data.localMode}</dd></div>
              {data.accommodationAddress && <div><dt>Accommodation</dt><dd>{data.accommodationAddress}</dd></div>}
              <div><dt>Trip type</dt><dd>{data.tripType}</dd></div><div><dt>Travel pace</dt><dd>{data.travelStyle}</dd></div>
            </dl>
            <button className="ct-edit" type="button" onClick={() => setStep(0)}>Edit details</button>
          </div>}
          {message && <p className="ct-error ct-message" role="alert">{message}</p>}
          <div className="ct-actions">
            {step > 0 && <button type="button" className="ct-back-button" disabled={busy} onClick={() => { setErrors({}); setStep(step - 1); }}><ArrowLeft size={16} /> Back</button>}
            <button className="ct-next" type="submit" disabled={busy}>
              {busy ? "Creating trip..." : step === 2 ? "Explore recommended places" : "Continue"} <ArrowRight size={18} />
            </button>
          </div>
        </form>
      </section>
    </main>
  </div>;
}
