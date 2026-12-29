import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Compass } from "lucide-react";
import api from "../api/axiosInstance";
import TripRecommendations from "../components/trip/TripRecommendations";
import "../components/trip/TripRecommendations.css";

export default function TripRecommendationsPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [trip, setTrip] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    setTrip(null);
    setError("");
    Promise.all([api.get("/trips/" + id), api.get("/planner/" + id)]).then(([tripResponse, planResponse]) => {
      if (!cancelled) setTrip({ ...tripResponse.data.trip, hasItinerary: Boolean(planResponse.data.days?.length) });
    }).catch((err) => {
      if (!cancelled) setError(err.response?.data?.message || "Could not load trip.");
    });
    return () => { cancelled = true; };
  }, [id]);
  return (
    <div className="tm-discovery-page">
      <header className="tm-topbar">
        <Link className="tm-brand" to="/dashboard"><span className="tm-brand-mark"><Compass size={23} /></span>TripMitra</Link>
        <Link className="tm-back" to={"/trip/" + id}><ArrowLeft size={16} /> Trip dashboard</Link>
      </header>
      <main className="tm-page-content">
        {error ? <p role="alert" className="tm-notice">{error}</p> : !trip ? <p className="tm-notice">Loading trip...</p> :
          <TripRecommendations trip={trip} hasItinerary={Boolean(trip.hasItinerary)}
            onGenerated={() => navigate("/trip/" + id + "?tab=planner", { replace: true })} />}
      </main>
    </div>
  );
}
