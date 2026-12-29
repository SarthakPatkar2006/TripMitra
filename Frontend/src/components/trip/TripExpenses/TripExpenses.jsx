import { useState, useEffect, useCallback } from "react";

import {
  getExpenses,
  createExpense,
  updateExpense,
  deleteExpense,
} from "../../../api/expenseApi";

import {
  getFinanceSummary,
  getCategories,
  getTimeline,
} from "../../../api/financeApi";
import ExpenseSummaryCards from "./ExpenseSummaryCards";
import BudgetOverviewCard from "./BudgetOverviewCard";
import ExpenseCategoryChart from "./ExpenseCategoryChart";
import ExpenseTimeline from "./ExpenseTimeline";
import ExpenseList from "./ExpenseList";
import ExpenseModal from "./ExpenseModal";
import TripSettlements from "./TripSettlements";
import TripAccount from "./TripAccount";
import ExpenseSkeleton from "./ExpenseSkeleton";

import "./TripExpenses.css";

const TABS = [
  {
    id: "dashboard",
    label: "Overview",
  },
  {
    id: "expenses",
    label: "Expenses",
  },
  {
    id: "settlements",
    label: "Settlements",
  },
  {
    id: "account",
    label: "Account",
  },
];

export default function TripExpenses({
  tripId,
  members,
}) {
  const [activeTab, setActiveTab] =
    useState("dashboard");

  const [loading, setLoading] =
    useState(true);
  const [loadError, setLoadError] = useState("");

  const [expenses, setExpenses] =
    useState([]);

  const [summary, setSummary] =
    useState(null);

  const [categories, setCategories] =
    useState([]);

  const [timeline, setTimeline] =
    useState([]);

  const [showModal, setShowModal] =
    useState(false);

  const [editingExpense, setEditingExpense] =
    useState(null);
  const [deleteExpenseId, setDeleteExpenseId] = useState(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  const fetchData =
    useCallback(async () => {
      try {
        setLoading(true);
        setLoadError("");

        const [
          expenseRes,
          summaryRes,
          categoryRes,
          timelineRes,
        ] =
          await Promise.all([
            getExpenses(tripId),
            getFinanceSummary(tripId),
            getCategories(tripId),
            getTimeline(tripId),
          ]);

        setExpenses(
          expenseRes.data.expenses || []
        );

        setSummary(
          summaryRes.data.summary
        );

        setCategories(
          categoryRes.data.categories ||
            []
        );

        setTimeline(
          timelineRes.data.timeline ||
            []
        );
      } catch (err) {
        console.error("Expense dashboard load failed:", err);
        setLoadError(err.response?.data?.message || "Could not load shared expenses. Check that you have joined this trip and try again.");
      } finally {
        setLoading(false);
      }
    }, [tripId]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const handleAddExpense = () => {
    setEditingExpense(null);
    setShowModal(true);
  };

  const handleEditExpense = (
    expense
  ) => {
    setEditingExpense(expense);
    setShowModal(true);
  };

  const handleDeleteExpense = (id) => { setDeleteError(""); setDeleteExpenseId(id); };

  const confirmDeleteExpense = async () => {
    if (!deleteExpenseId || deleteBusy) return;
    setDeleteBusy(true);
    try {
      await deleteExpense(deleteExpenseId);
      setDeleteExpenseId(null);
      await fetchData();
    } catch (error) {
      setDeleteError(error.response?.data?.message || "Could not delete this expense.");
    } finally { setDeleteBusy(false); }
  };

  if (loading) {
    return <ExpenseSkeleton />;
  }

  return (
    <div className="trip-expenses">

      {/* Header */}

      <div className="expense-page-header">

        <div>

          <h1>
            Expense Dashboard
          </h1>

          <p>
            Record shared spending and settle trip
            balances.
          </p>

        </div>

        <button
          className="primary-btn"
          onClick={
            handleAddExpense
          }
        >
          Add Expense
        </button>

      </div>

      {/* Tabs */}

      {loadError && <div className="expense-load-error" role="alert"><span>{loadError}</span><button type="button" onClick={fetchData}>Retry</button></div>}

      <div className="expense-tabs">

        {TABS.map((tab) => (
          <button
            key={tab.id}
            className={
              activeTab === tab.id
                ? "tab active"
                : "tab"
            }
            onClick={() =>
              setActiveTab(tab.id)
            }
          >
            {tab.label}
          </button>
        ))}

      </div>

      {/* Dashboard (Overview) */}

      {activeTab ===
        "dashboard" && (
        <>

          <ExpenseSummaryCards
            budget={
              summary?.budget
            }
            totalSpent={
              summary?.totalSpent
            }
            remaining={
              summary?.remaining
            }
            memberCount={
              summary?.totalPeople
            }
            perHead={
              summary?.costPerPerson
            }
          />

          <div className="dashboard-grid">

            <BudgetOverviewCard
              budget={
                summary?.budget
              }
              spent={
                summary?.totalSpent
              }
              remaining={
                summary?.remaining
              }
              percent={
                summary?.budgetUsage
              }
              status={
                summary?.budgetStatus
              }
            />

          </div>

          <div className="dashboard-grid">

            <ExpenseCategoryChart
              categories={
                categories
              }
            />

            <ExpenseTimeline
              timeline={
                timeline
              }
            />

          </div>

        </>
      )}

      {/* Expenses */}

      {activeTab ===
        "expenses" && (
        <ExpenseList
          expenses={expenses}
          onAddExpense={
            handleAddExpense
          }
          onEditExpense={
            handleEditExpense
          }
          onDeleteExpense={
            handleDeleteExpense
          }
        />
      )}

      {/* Settlements */}

      {activeTab ===
        "settlements" && (
        <TripSettlements
          tripId={tripId}
        />
      )}

      {activeTab === "account" && <TripAccount tripId={tripId} />}

      {/* Modal */}

      {showModal && (
        <ExpenseModal
          tripId={tripId}
          members={members}
          expense={
            editingExpense
          }
          onClose={() =>
            setShowModal(false)
          }
          onSuccess={fetchData}
        />
      )}

      {deleteExpenseId && <div className="expense-confirm-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !deleteBusy) setDeleteExpenseId(null); }}>
        <section className="expense-confirm" role="alertdialog" aria-modal="true" aria-labelledby="expense-confirm-title">
          <h2 id="expense-confirm-title">Delete this expense?</h2>
          <p>It will be removed from the shared trip total and settlement balances.</p>
          {deleteError && <p className="expense-confirm-error" role="alert">{deleteError}</p>}
          <div><button type="button" disabled={deleteBusy} onClick={() => setDeleteExpenseId(null)}>Keep expense</button><button type="button" className="danger" disabled={deleteBusy} onClick={confirmDeleteExpense}>{deleteBusy ? "Deleting…" : "Delete expense"}</button></div>
        </section>
      </div>}

    </div>
  );
}
