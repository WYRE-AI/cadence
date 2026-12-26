import { Routes, Route, useParams, useNavigate, Navigate } from "react-router";
import { useEffect, useState, type ReactNode } from "react";
import { httpApiClient } from "./api/client.js";
import { httpAdminClient } from "./api/admin.js";
import type { EventType, RoutingForm } from "./api/admin.js";
import { BookingPage } from "./pages/BookingPage.js";
import { ManageBookingPage } from "./pages/ManageBookingPage.js";
import { PollPage } from "./pages/PollPage.js";
import { RoutingFormPage } from "./pages/RoutingFormPage.js";
import { AuthGate } from "./components/AuthGate.js";
import { AppShell } from "./components/AppShell.js";
import { Dashboard } from "./pages/admin/Dashboard.js";
import { EventTypeEditor } from "./pages/admin/EventTypeEditor.js";
import { AvailabilityEditor } from "./pages/admin/AvailabilityEditor.js";
import { PollsPage } from "./pages/admin/PollsPage.js";
import { PollEditor } from "./pages/admin/PollEditor.js";
import { PollDetail } from "./pages/admin/PollDetail.js";
import { RoutingFormsPage } from "./pages/admin/RoutingFormsPage.js";
import { RoutingFormEditor } from "./pages/admin/RoutingFormEditor.js";
import { AnalyticsPage } from "./pages/admin/AnalyticsPage.js";
import { CalendarsPage } from "./pages/admin/CalendarsPage.js";
import { BrandingPage } from "./pages/admin/BrandingPage.js";
import { Landing } from "./pages/Landing.js";
import { Spinner } from "./components/Spinner.js";
import { useEventTypeBySlug } from "./api/queries.js";
import { defaultTimezone } from "./lib/time.js";

const api = httpApiClient();
const adminApi = httpAdminClient();

function BookingRoute() {
  const { eventTypeId } = useParams();
  if (!eventTypeId) return <Navigate to="/" replace />;
  return <BookingPage api={api} eventTypeId={eventTypeId} timezone={defaultTimezone()} />;
}

function SlugBookingRoute() {
  const { userSlug, eventSlug } = useParams();
  const resolved = useEventTypeBySlug(api, userSlug ?? "", eventSlug ?? "");
  if (resolved.isLoading) return <Spinner />;
  if (resolved.isError || !resolved.data) return <Navigate to="/" replace />;
  return <BookingPage api={api} eventTypeId={resolved.data.id} timezone={defaultTimezone()} />;
}

function PollRoute() {
  const { pollId } = useParams();
  if (!pollId) return <Navigate to="/" replace />;
  return <PollPage api={api} pollId={pollId} timezone={defaultTimezone()} />;
}

function RoutingFormRoute() {
  const { userSlug, formSlug } = useParams();
  const nav = useNavigate();
  if (!userSlug || !formSlug) return <Navigate to="/" replace />;
  return <RoutingFormPage api={api} userSlug={userSlug} formSlug={formSlug} onNavigate={(path) => nav(path)} />;
}

function ManageRoute({ mode }: { mode: "cancel" | "reschedule" }) {
  const { token } = useParams();
  if (!token) return <Navigate to="/" replace />;
  return <ManageBookingPage api={api} mode={mode} token={token} />;
}

/** Send unauthenticated admin visitors to the branded landing (provider picker). */
function login() { window.location.href = "/"; }

/** Wrap an admin page in the auth gate + persistent app shell. */
function adminPage(content: ReactNode) {
  return (
    <AuthGate api={adminApi} onUnauthenticated={login}>
      <AppShell api={adminApi}>{content}</AppShell>
    </AuthGate>
  );
}

function AdminHome() {
  const nav = useNavigate();
  return adminPage(
    <Dashboard api={adminApi} onNew={() => nav("/admin/event-types/new")} onEdit={(id) => nav(`/admin/event-types/${id}`)} />,
  );
}

function AdminEventType() {
  const { id } = useParams();
  const nav = useNavigate();
  const [existing, setExisting] = useState<EventType | null>(null);
  const [loaded, setLoaded] = useState(id === "new");
  useEffect(() => {
    if (id && id !== "new") {
      void adminApi.listEventTypes().then((list) => { setExisting(list.find((e) => e.id === id) ?? null); setLoaded(true); });
    }
  }, [id]);
  if (!loaded) return null;
  return adminPage(<EventTypeEditor api={adminApi} existing={existing} onSaved={() => nav("/admin")} />);
}

function AdminAvailability() {
  return adminPage(<AvailabilityEditor api={adminApi} />);
}

function AdminPolls() {
  const nav = useNavigate();
  return adminPage(<PollsPage api={adminApi} onNew={() => nav("/admin/polls/new")} onOpen={(id) => nav(`/admin/polls/${id}`)} />);
}

function AdminPollNew() {
  const nav = useNavigate();
  return adminPage(<PollEditor api={adminApi} publicApi={api} timezone={defaultTimezone()} onSaved={(p) => nav(`/admin/polls/${p.id}`)} />);
}

function AdminPollDetail() {
  const { id } = useParams();
  if (!id) return <Navigate to="/admin/polls" replace />;
  return adminPage(<PollDetail api={adminApi} pollId={id} timezone={defaultTimezone()} />);
}

function AdminRoutingForms() {
  const nav = useNavigate();
  return adminPage(<RoutingFormsPage api={adminApi} onNew={() => nav("/admin/routing-forms/new")} onOpen={(id) => nav(`/admin/routing-forms/${id}`)} />);
}

function AdminAnalytics() {
  return adminPage(<AnalyticsPage api={adminApi} />);
}

function AdminCalendars() {
  return adminPage(<CalendarsPage api={adminApi} />);
}

function AdminBranding() {
  return adminPage(<BrandingPage api={adminApi} />);
}

function AdminRoutingForm() {
  const { id } = useParams();
  const nav = useNavigate();
  const [existing, setExisting] = useState<RoutingForm | null>(null);
  const [loaded, setLoaded] = useState(id === "new");
  useEffect(() => {
    if (id && id !== "new") {
      void adminApi.getRoutingForm(id).then((form) => { setExisting(form); setLoaded(true); });
    }
  }, [id]);
  if (!loaded) return null;
  return adminPage(<RoutingFormEditor api={adminApi} existing={existing} onSaved={() => nav("/admin/routing-forms")} />);
}

export function App() {
  return (
    <Routes>
      <Route path="/" element={<Landing />} />
      <Route path="/admin" element={<AdminHome />} />
      <Route path="/admin/event-types/:id" element={<AdminEventType />} />
      <Route path="/admin/availability" element={<AdminAvailability />} />
      <Route path="/admin/polls" element={<AdminPolls />} />
      <Route path="/admin/polls/new" element={<AdminPollNew />} />
      <Route path="/admin/polls/:id" element={<AdminPollDetail />} />
      <Route path="/admin/routing-forms" element={<AdminRoutingForms />} />
      <Route path="/admin/routing-forms/new" element={<AdminRoutingForm />} />
      <Route path="/admin/routing-forms/:id" element={<AdminRoutingForm />} />
      <Route path="/admin/analytics" element={<AdminAnalytics />} />
      <Route path="/admin/calendars" element={<AdminCalendars />} />
      <Route path="/admin/branding" element={<AdminBranding />} />
      <Route path="/poll/:pollId" element={<PollRoute />} />
      <Route path="/route/:userSlug/:formSlug" element={<RoutingFormRoute />} />
      <Route path="/:userSlug/:eventSlug" element={<SlugBookingRoute />} />
      <Route path="/:eventTypeId" element={<BookingRoute />} />
      <Route path="/booking/:token/cancel" element={<ManageRoute mode="cancel" />} />
      <Route path="/booking/:token/reschedule" element={<ManageRoute mode="reschedule" />} />
      <Route path="*" element={<Landing />} />
    </Routes>
  );
}
