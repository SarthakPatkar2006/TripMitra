import { LayoutGrid, Route, Users, Wallet } from "lucide-react";

const tabs = [
  { key: "overview", label: "Overview", icon: LayoutGrid },
  { key: "planner", label: "Route", icon: Route },
  { key: "members", label: "Members", icon: Users },
  { key: "expenses", label: "Expenses", icon: Wallet },
];

export default function TripTabs({ activeTab, setActiveTab }) {
  return <nav className="td-tabs" aria-label="Trip sections">
    {tabs.map(({ key, label, icon: Icon }) => (
      <button key={key} type="button" className={activeTab === key ? "is-active" : ""}
        aria-current={activeTab === key ? "page" : undefined} onClick={() => setActiveTab(key)}>
        <Icon size={18} /> {label}
      </button>
    ))}
  </nav>;
}
