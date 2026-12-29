import React, { lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import ProtectedRoute from "./pages/ProtectedRoute";
import PublicRoute from "./pages/PublicRoute";
const Login = lazy(() => import('./pages/Login'));
const LandingPage = lazy(() => import('./pages/LandingPage'));
const Register = lazy(() => import('./pages/Register'));
const Dashboard = lazy(() => import('./pages/Dashboard'));
const CreateTrip = lazy(() => import('./pages/CreateTrip'));
const TripDetails = lazy(() => import('./pages/TripDetails'));
const TripRecommendationsPage = lazy(() => import('./pages/TripRecommendationsPage'));
const InviteResponse = lazy(() => import('./pages/InviteResponse'));
const InvitePage = lazy(() => import('./pages/InvitePage'));
function App() {
  return (
    <BrowserRouter>
      <Suspense fallback={<div className="td-status" role="status">Loading TripMitra…</div>}>
      <Routes>
  <Route path="/" element={<LandingPage />} />

  <Route
    path="/login"
    element={
      <PublicRoute>
        <Login />
      </PublicRoute>
    }
  />

<Route
  path="/invite/:token"
  element={<InvitePage />}
/>
  <Route
    path="/register"
    element={
      <PublicRoute>
        <Register />
      </PublicRoute>
    }
  />

  <Route
    path="/dashboard"
    element={
      <ProtectedRoute>
        <Dashboard />
      </ProtectedRoute>
    }
  />

  <Route
    path="/create-trip"
    element={
      <ProtectedRoute>
        <CreateTrip />
      </ProtectedRoute>
    }
  />

  <Route path="/trip/:id/recommendations" element={
    <ProtectedRoute><TripRecommendationsPage /></ProtectedRoute>
  } />

  <Route
    path="/trip/:id"
    element={
      <ProtectedRoute>
        <TripDetails />
      </ProtectedRoute>
    }
  />

  <Route
    path="/invite/accept/:invitationId"
    element={
      <ProtectedRoute>
        <InviteResponse />
      </ProtectedRoute>
    }
  />
  <Route path="*" element={<Navigate to="/" replace />} />
</Routes>
      </Suspense>
    </BrowserRouter>
  );
}

export default App;
