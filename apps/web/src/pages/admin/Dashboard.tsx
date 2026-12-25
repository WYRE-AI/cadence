import { CalendarIcon, PlusIcon } from "../../components/icons.js";
import type { AdminApiClient } from "../../api/admin.js";
import { useMyEventTypes, useMe } from "../../api/adminQueries.js";
import { Spinner } from "../../components/Spinner.js";
import { PageHeader } from "../../components/AppShell.js";

export interface DashboardProps {
  api: AdminApiClient;
  onNew: () => void;
  onEdit: (id: string) => void;
}

export function Dashboard({ api, onNew, onEdit }: DashboardProps) {
  const q = useMyEventTypes(api);
  const me = useMe(api);
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const userSlug = me.data?.slug;
  // Prefer the friendly /{userSlug}/{eventSlug} link; fall back to the id-route
  // while the user's slug is still loading.
  const bookingPath = (eventSlug: string, id: string) => (userSlug ? `/${userSlug}/${eventSlug}` : `/${id}`);

  return (
    <div className="page-pad">
      <PageHeader
        title="Event types"
        lede="The meeting templates people can book. Share each one's link."
        actions={
          <button className="btn-primary" onClick={onNew}>
            <PlusIcon size={16} /> New event type
          </button>
        }
      />

      {q.isLoading && <Spinner />}
      {q.isError && <p className="error">Could not load your event types.</p>}

      {q.data?.length === 0 && (
        <div className="empty">
          <span className="empty-icon"><CalendarIcon size={24} /></span>
          <h3>No event types yet</h3>
          <p>Create your first event type, then share its booking link with invitees.</p>
          <button className="btn-primary" onClick={onNew}>
            <PlusIcon size={16} /> Create event type
          </button>
        </div>
      )}

      {q.data && q.data.length > 0 && (
        <div className="list">
          {q.data.map((et) => (
            <div key={et.id} className="list-row">
              <div className="grow">
                <div className="row-title">{et.title}</div>
                <div className="row" style={{ gap: "var(--s-2)", marginTop: "var(--s-2)", flexWrap: "wrap" }}>
                  <span className="chip">{et.durationMinutes} min</span>
                  <span className="chip">{et.policy.replace(/_/g, " ").toLowerCase()}</span>
                  <a className="chip" href={bookingPath(et.slug, et.id)}>
                    {origin.replace(/^https?:\/\//, "")}{bookingPath(et.slug, et.id)}
                  </a>
                </div>
              </div>
              <button className="btn-secondary" onClick={() => onEdit(et.id)}>
                Edit
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
