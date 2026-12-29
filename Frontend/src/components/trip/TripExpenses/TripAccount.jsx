import { useCallback, useEffect, useState } from "react";
import { ArrowDownLeft, ArrowUpRight, RefreshCw, Wallet } from "lucide-react";
import { getSettlements } from "../../../api/financeApi";
import "./TripAccount.css";

const formatCurrency = (amount = 0) => new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
}).format(Number(amount) || 0);

function getCurrentUserId() {
  try {
    const user = JSON.parse(localStorage.getItem("user") || "{}");
    return String(user._id || user.id || "");
  } catch {
    return "";
  }
}

export default function TripAccount({ tripId }) {
  const [balances, setBalances] = useState([]);
  const [settlements, setSettlements] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const currentUserId = getCurrentUserId();

  const fetchAccount = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const { data } = await getSettlements(tripId);
      setBalances(data.balances || []);
      setSettlements(data.settlements || []);
    } catch (requestError) {
      setError(requestError.response?.data?.message || "Could not load your settlement details.");
    } finally {
      setLoading(false);
    }
  }, [tripId]);

  useEffect(() => { fetchAccount(); }, [fetchAccount]);

  if (loading) return <section className="trip-account-state" aria-live="polite">Loading your account…</section>;
  if (error) return <section className="trip-account-state is-error" role="alert"><p>{error}</p><button type="button" onClick={fetchAccount}><RefreshCw size={15} /> Try again</button></section>;

  const memberBalance = balances.find((member) => String(member.userId) === currentUserId);
  const myBalance = Number(memberBalance?.balance || 0);
  const payments = settlements.filter((item) => String(item.from) === currentUserId);
  const receivables = settlements.filter((item) => String(item.to) === currentUserId);

  const renderTransfers = (items, direction) => items.length ? items.map((item, index) => {
    const personName = direction === "pay" ? item.toName : item.fromName;
    const personId = direction === "pay" ? item.to : item.from;
    const personEmail = balances.find((member) => String(member.userId) === String(personId))?.email;
    return <article className={`account-transfer is-${direction}`} key={`${item.from}-${item.to}-${index}`}>
      <div className="account-transfer-icon">{direction === "pay" ? <ArrowUpRight size={19} /> : <ArrowDownLeft size={19} />}</div>
      <div className="account-transfer-person"><strong>{personName}</strong><span>{personEmail || (direction === "pay" ? "You pay this member" : "This member pays you")}</span></div>
      <strong className="account-transfer-amount">{formatCurrency(item.amount)}</strong>
    </article>;
  }) : <div className="account-transfer-empty">{direction === "pay" ? "You have nothing to pay right now." : "No one needs to pay you right now."}</div>;

  return <section className="trip-account">
    <header className="trip-account-header">
      <div className="trip-account-title"><span className="trip-account-icon"><Wallet size={21} /></span><div><span className="trip-account-kicker">PERSONAL SUMMARY</span><h2>Your expense account</h2><p>Your part of the group’s suggested settlements.</p></div></div>
      <button type="button" className="trip-account-refresh" onClick={fetchAccount}><RefreshCw size={15} /> Refresh</button>
    </header>

    <div className={`account-net-card ${myBalance > 0.01 ? "is-credit" : myBalance < -0.01 ? "is-debt" : "is-even"}`}>
      <div><span>Net balance</span><p>{myBalance > 0.01 ? "The group owes you" : myBalance < -0.01 ? "You owe the group" : "Your expenses are balanced"}</p></div>
      <strong>{formatCurrency(Math.abs(myBalance))}</strong>
    </div>

    {!currentUserId || !memberBalance ? <p className="trip-account-note">We couldn’t match this login to a trip member. Refresh or sign in again to load your personal totals.</p> : <div className="account-transfer-columns">
      <section className="account-transfer-section">
        <div className="account-section-heading"><span className="account-section-icon pay"><ArrowUpRight size={17} /></span><div><h3>You need to pay</h3><p>Suggested transfers from you to other members</p></div><strong>{payments.length}</strong></div>
        <div className="account-transfer-list">{renderTransfers(payments, "pay")}</div>
      </section>
      <section className="account-transfer-section">
        <div className="account-section-heading"><span className="account-section-icon receive"><ArrowDownLeft size={17} /></span><div><h3>You should receive</h3><p>Suggested transfers from other members to you</p></div><strong>{receivables.length}</strong></div>
        <div className="account-transfer-list">{renderTransfers(receivables, "receive")}</div>
      </section>
    </div>}

    <p className="trip-account-disclaimer">These are suggested transfers based on recorded expenses. TripMitra does not process payments or mark transfers as paid.</p>
  </section>;
}
