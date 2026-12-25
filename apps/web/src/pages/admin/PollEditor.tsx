import { useState, type FormEvent } from "react";
import { DateTime } from "luxon";
import type { AdminApiClient, CreatedPoll } from "../../api/admin.js";
import type { ApiClient } from "../../api/client.js";
import { useMyEventTypes, useCreatePoll } from "../../api/adminQueries.js";
import { useAvailability } from "../../api/queries.js";
import { Spinner } from "../../components/Spinner.js";
import { PageHeader } from "../../components/AppShell.js";
import { groupSlotsByDay, formatSlotTime, formatDayHeading } from "../../lib/time.js";

export interface PollEditorProps {
  api: AdminApiClient;
  /** Candidate slots come from the public availability API — same data invitees see. */
  publicApi: ApiClient;
  timezone: string;
  onSaved: (poll: CreatedPoll) => void;
}

const MAX_OPTIONS = 20;

function CandidateSlots({ publicApi, eventTypeId, rangeStart, rangeEnd, timezone, selected, onToggle }: {
  publicApi: ApiClient; eventTypeId: string; rangeStart: string; rangeEnd: string; timezone: string;
  selected: Map<string, { start: string; end: string }>;
  onToggle: (slot: { start: string; end: string }) => void;
}) {
  const availability = useAvailability(publicApi, { eventTypeId, rangeStart, rangeEnd });
  if (availability.isLoading) return <Spinner />;
  if (availability.isError) return <p className="error">Could not load available slots.</p>;
  const slots = availability.data?.slots ?? [];
  if (slots.length === 0) return <p className="muted">No open slots in this date range.</p>;
  return (
    <>
      {groupSlotsByDay(slots, timezone).map((day) => (
        <div key={day.date} style={{ marginBottom: "var(--s-4)" }}>
          <div className="section-head" style={{ margin: "0 0 var(--s-2)" }}>
            <h2>{formatDayHeading(day.date)}</h2>
          </div>
          <div className="row" style={{ flexWrap: "wrap", gap: "var(--s-2)" }}>
            {day.slots.map((s) => {
              const label = `${formatDayHeading(day.date)} ${formatSlotTime(s.start, timezone)}`;
              const checked = selected.has(s.start);
              return (
                <label key={s.start} className="chip" style={{
                  cursor: "pointer",
                  fontFamily: "var(--font-mono)",
                  ...(checked
                    ? { background: "var(--cadence-cyan-tint)", borderColor: "var(--cadence-cyan)", color: "var(--fg)" }
                    : {}),
                }}>
                  <input type="checkbox" aria-label={label} checked={checked}
                    onChange={() => onToggle({ start: s.start, end: s.end })} />
                  {formatSlotTime(s.start, timezone)}
                </label>
              );
            })}
          </div>
        </div>
      ))}
    </>
  );
}

export function PollEditor({ api, publicApi, timezone, onSaved }: PollEditorProps) {
  const eventTypes = useMyEventTypes(api);
  const createPoll = useCreatePoll(api);
  const [eventTypeId, setEventTypeId] = useState("");
  const [title, setTitle] = useState("");
  const today = DateTime.now().setZone(timezone).toISODate()!;
  const [startDate, setStartDate] = useState(today);
  const [endDate, setEndDate] = useState(DateTime.now().setZone(timezone).plus({ days: 14 }).toISODate()!);
  const [selected, setSelected] = useState<Map<string, { start: string; end: string }>>(new Map());
  const [error, setError] = useState<string | null>(null);

  const rangeStart = DateTime.fromISO(startDate, { zone: timezone }).startOf("day").toUTC().toISO()!;
  const rangeEnd = DateTime.fromISO(endDate, { zone: timezone }).endOf("day").toUTC().toISO()!;

  function toggle(slot: { start: string; end: string }) {
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(slot.start)) next.delete(slot.start);
      else next.set(slot.start, slot);
      return next;
    });
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) { setError("Title is required."); return; }
    if (!eventTypeId) { setError("Pick an event type."); return; }
    if (selected.size < 2) { setError("Pick at least 2 time options."); return; }
    if (selected.size > MAX_OPTIONS) { setError(`Pick at most ${MAX_OPTIONS} time options.`); return; }
    setError(null);
    createPoll.mutate(
      { eventTypeId, title: title.trim(), options: [...selected.values()] },
      {
        onSuccess: (poll) => onSaved(poll),
        onError: () => setError("Could not create the poll — try again."),
      },
    );
  }

  return (
    <div className="page-pad">
      <PageHeader
        title="New poll"
        lede="Propose a handful of times for the group to vote on."
      />
      <form onSubmit={submit} className="card card-pad-lg">
        <div className="field"><label htmlFor="poll-title">Title</label>
          <input id="poll-title" value={title} onChange={(e) => setTitle(e.target.value)} /></div>
        <div className="field"><label htmlFor="poll-event-type">Event type</label>
          <select id="poll-event-type" value={eventTypeId}
            onChange={(e) => { setEventTypeId(e.target.value); setSelected(new Map()); }}>
            <option value="">Select an event type…</option>
            {eventTypes.data?.map((et) => <option key={et.id} value={et.id}>{et.title}</option>)}
          </select></div>
        <div className="row" style={{ gap: "var(--s-4)", alignItems: "flex-start" }}>
          <div className="field grow" style={{ flex: 1 }}><label htmlFor="poll-range-start">From</label>
            <input id="poll-range-start" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} /></div>
          <div className="field grow" style={{ flex: 1 }}><label htmlFor="poll-range-end">To</label>
            <input id="poll-range-end" type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} /></div>
        </div>

        <div className="section-head">
          <h2>Time options ({selected.size} selected, 2–{MAX_OPTIONS})</h2>
        </div>
        {eventTypeId
          ? <CandidateSlots publicApi={publicApi} eventTypeId={eventTypeId} rangeStart={rangeStart}
              rangeEnd={rangeEnd} timezone={timezone} selected={selected} onToggle={toggle} />
          : <p className="muted">Pick an event type to see open slots.</p>}

        {error && <p className="error" style={{ marginTop: "var(--s-4)" }}>{error}</p>}
        <button type="submit" className="btn-primary" style={{ marginTop: "var(--s-4)" }} disabled={createPoll.isPending}>Create poll</button>
      </form>
    </div>
  );
}
