import { useState, type FormEvent } from "react";
import { LinkIcon, CheckIcon, TrashIcon, PlusIcon } from "../../components/icons.js";
import type { AdminApiClient } from "../../api/admin.js";
import { useCalendars, useConnectCaldav, useDisconnectCalendar, useSetPrimaryCalendar } from "../../api/adminQueries.js";
import { Spinner } from "../../components/Spinner.js";
import { PageHeader } from "../../components/AppShell.js";

export interface CalendarsPageProps {
  api: AdminApiClient;
}

const PROVIDER_LABEL: Record<string, string> = { m365: "Microsoft 365", google: "Google Calendar", caldav: "CalDAV" };

export function CalendarsPage({ api }: CalendarsPageProps) {
  const q = useCalendars(api);
  const disconnect = useDisconnectCalendar(api);
  const setPrimary = useSetPrimaryCalendar(api);

  const connect = (
    <button
      className="btn-primary"
      disabled={!q.data?.googleConfigured}
      title={q.data?.googleConfigured ? undefined : "Google OAuth is not configured on the server yet."}
      onClick={() => { window.location.href = api.googleConnectUrl(); }}
    >
      <PlusIcon size={16} /> Connect Google Calendar
    </button>
  );

  return (
    <div className="page-pad">
      <PageHeader
        title="Calendars"
        lede="Connect a calendar so Cadence can read availability and write events. Microsoft 365 is connected at sign-in."
        actions={connect}
      />

      <AddCaldav api={api} />

      {q.isLoading && <Spinner />}
      {q.isError && <p className="error">Could not load your connected calendars.</p>}

      {q.data && q.data.calendars.length === 0 && (
        <div className="empty">
          <span className="empty-icon"><LinkIcon size={24} /></span>
          <h3>No calendars connected</h3>
          <p>Connect a Google calendar to add its availability and write bookings to it.</p>
          {connect}
        </div>
      )}

      {q.data && q.data.calendars.length > 0 && (
        <div className="list">
          {q.data.calendars.map((c) => (
            <div key={c.id} className="list-row">
              <div className="grow">
                <div className="row-title">{PROVIDER_LABEL[c.provider] ?? c.provider}</div>
                <div className="row-sub">{c.externalId}</div>
              </div>
              <div className="row" style={{ gap: "var(--s-2)" }}>
                {c.isPrimary ? (
                  <span className="badge is-cyan"><CheckIcon size={12} /> Primary</span>
                ) : (
                  <button className="btn-secondary" disabled={setPrimary.isPending} onClick={() => setPrimary.mutate(c.id)}>
                    Make primary
                  </button>
                )}
                <button className="btn-ghost-danger" disabled={disconnect.isPending} onClick={() => disconnect.mutate(c.id)}>
                  <TrashIcon size={14} /> Disconnect
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Inline disclosure to attach a CalDAV calendar by app password (iCloud / Fastmail /
 *  generic). No OAuth redirect: the creds POST straight to the server, which validates
 *  them. The app password field is type=password and never read back from the server. */
function AddCaldav({ api }: { api: AdminApiClient }) {
  const [open, setOpen] = useState(false);
  const [serverUrl, setServerUrl] = useState("");
  const [username, setUsername] = useState("");
  const [appPassword, setAppPassword] = useState("");
  const [calendarUrl, setCalendarUrl] = useState("");
  const connect = useConnectCaldav(api);

  const reset = () => {
    setServerUrl(""); setUsername(""); setAppPassword(""); setCalendarUrl("");
    connect.reset();
  };
  const close = () => { setOpen(false); reset(); };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    connect.mutate(
      { serverUrl, username, appPassword, ...(calendarUrl ? { calendarUrl } : {}) },
      { onSuccess: close },
    );
  };

  if (!open) {
    return (
      <button className="btn-secondary" style={{ marginBottom: "var(--s-4)" }} onClick={() => setOpen(true)}>
        <LinkIcon size={16} /> Add CalDAV calendar
      </button>
    );
  }

  return (
    <form className="card card-pad-lg" style={{ marginBottom: "var(--s-4)" }} onSubmit={submit} aria-label="Add CalDAV calendar">
      <h3 style={{ marginTop: 0 }}>Add CalDAV calendar</h3>
      <div className="field"><label htmlFor="caldav-server">Server URL</label>
        <input id="caldav-server" value={serverUrl} required
          onChange={(e) => setServerUrl(e.target.value)} placeholder="https://caldav.icloud.com" /></div>
      <div className="field"><label htmlFor="caldav-username">Username</label>
        <input id="caldav-username" value={username} required
          onChange={(e) => setUsername(e.target.value)} placeholder="you@example.com" /></div>
      <div className="field"><label htmlFor="caldav-password">App password</label>
        <input id="caldav-password" type="password" value={appPassword} required
          onChange={(e) => setAppPassword(e.target.value)} placeholder="app-specific password" /></div>
      <div className="field"><label htmlFor="caldav-calendar">Calendar URL (optional)</label>
        <input id="caldav-calendar" value={calendarUrl}
          onChange={(e) => setCalendarUrl(e.target.value)} placeholder="Leave blank to use the first calendar" /></div>

      {connect.isError && (
        <p className="error">Could not connect. Check the server URL, username, and app password.</p>
      )}

      <div className="row" style={{ gap: "var(--s-2)" }}>
        <button type="submit" className="btn-primary" disabled={connect.isPending}>
          {connect.isPending ? "Connecting…" : "Connect"}
        </button>
        <button type="button" className="btn-secondary" disabled={connect.isPending} onClick={close}>
          Cancel
        </button>
      </div>
    </form>
  );
}
