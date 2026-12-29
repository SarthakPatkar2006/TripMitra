import { Link } from "react-router-dom";
import {
  ArrowRight, CalendarDays, Compass, IndianRupee, MapPin, Route, Sparkles, Users,
  Wallet, Map, Check, SlidersHorizontal,
} from "lucide-react";
import scenery from "../components/planner/images/waterfall.jpg";
import coast from "../components/planner/images/beach.jpg";
import "./LandingPage.css";

const features = [
  { icon: Compass, title: "Discover places", text: "Explore real places matched to your destination and trip type." },
  { icon: Route, title: "Plan your route", text: "Turn your chosen stops into a practical, day-by-day itinerary." },
  { icon: Users, title: "Travel together", text: "Invite your group and keep the trip plan in one shared space." },
  { icon: Wallet, title: "Track expenses", text: "Record group spending and see who owes whom." },
];
const steps = [
  { icon: SlidersHorizontal, title: "Add trip details", text: "Choose your starting point, destination, dates and travel preferences." },
  { icon: MapPin, title: "Pick your places", text: "Browse relevant places and select the stops you want to visit." },
  { icon: CalendarDays, title: "Get your itinerary", text: "Generate a route and manage it with your group." },
];

export default function LandingPage() {
  return <div className="lp-page">
    <header className="lp-nav lp-width">
      <Link to="/" className="lp-brand"><span><Compass size={22} /></span>TripMitra</Link>
      <nav className="lp-nav-links" aria-label="Landing navigation">
        <a href="#features">Features</a><a href="#how-it-works">How it works</a>
      </nav>
      <div className="lp-nav-actions"><Link className="lp-signin" to="/login">Sign in</Link><Link className="lp-button" to="/register">Get started <ArrowRight size={17} /></Link></div>
    </header>
    <main>
      <section className="lp-hero lp-width">
        <div className="lp-hero-copy">
          <div className="lp-eyebrow"><Sparkles size={15} /> Collaborative trip planner</div>
          <h1>Your next trip,<br /><em>beautifully planned.</em></h1>
          <p>Discover places you’ll love, build a day-by-day route, and keep your travel group on the same page.</p>
          <div className="lp-hero-actions">
            <Link className="lp-button lp-button-large" to="/register">Start planning <ArrowRight size={19} /></Link>
            <a className="lp-outline" href="#how-it-works">See how it works</a>
          </div>
          <div className="lp-hero-tags"><span><Map size={16} /> Place discovery</span><span><CalendarDays size={16} /> Daily itineraries</span><span><IndianRupee size={16} /> Shared costs</span></div>
        </div>
        <div className="lp-hero-visual">
          <img src={scenery} alt="Waterfall flowing through a forest" />
          <div className="lp-photo-shade" />
          <div className="lp-photo-caption"><MapPin size={15} /> Travel inspiration</div>
          <div className="lp-preview">
            <div className="lp-preview-icon"><Route size={21} /></div>
            <div><small>Itinerary preview</small><strong>Day 1 · Your route</strong></div>
            <Check size={17} className="lp-preview-check" />
          </div>
        </div>
      </section>
      <section className="lp-feature-section lp-width" id="features">
        <div className="lp-section-heading"><div className="lp-kicker">TRIPMITRA FEATURES</div><h2>Everything for your trip</h2><p>From choosing places to sharing expenses.</p></div>
        <div className="lp-feature-grid">{features.map(({ icon: Icon, title, text }) => <article className="lp-feature" key={title}>
          <span className="lp-feature-icon"><Icon size={23} /></span><h3>{title}</h3><p>{text}</p>
        </article>)}</div>
      </section>
      <section className="lp-how lp-width" id="how-it-works">
        <div className="lp-how-image"><img src={coast} alt="Tropical beach and coastline" /></div>
        <div className="lp-how-copy"><div className="lp-kicker">HOW IT WORKS</div><h2>From idea to itinerary</h2>
          <div className="lp-steps">{steps.map(({ icon: Icon, title, text }, index) => <div className="lp-step" key={title}>
            <span className="lp-step-icon"><Icon size={19} /></span><div><small>STEP 0{index + 1}</small><h3>{title}</h3><p>{text}</p></div>
          </div>)}</div>
        </div>
      </section>
      <section className="lp-cta lp-width"><div><div className="lp-kicker">YOUR NEXT JOURNEY</div><h2>Ready to plan a trip?</h2></div>
        <Link className="lp-button lp-button-large" to="/register">Create an account <ArrowRight size={18} /></Link>
      </section>
    </main>
    <footer className="lp-footer lp-width"><Link className="lp-brand" to="/"><span><Compass size={20} /></span>TripMitra</Link><p>Collaborative travel planning</p><Link to="/login">Sign in</Link></footer>
  </div>;
}
