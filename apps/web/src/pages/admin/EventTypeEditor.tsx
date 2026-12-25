import { useState, type FormEvent } from "react";
import type { AdminApiClient, EventType, EventTypeInput } from "../../api/admin.js";
import type { IntakeQuestion, WorkflowStep } from "../../api/types.js";
import { useCalendars, useMe, useSaveEventType, useUsers } from "../../api/adminQueries.js";
import { PageHeader } from "../../components/AppShell.js";
import { PlusIcon, TrashIcon } from "../../components/icons.js";
import type { BookingPolicy } from "@cadence/shared";

const POLICIES: BookingPolicy[] = ["ONE_ON_ONE", "ROUND_ROBIN", "COLLECTIVE", "GROUP"];
const QUESTION_TYPES: { value: IntakeQuestion["type"]; label: string }[] = [
  { value: "text", label: "Short text" },
  { value: "textarea", label: "Long text" },
  { value: "select", label: "Dropdown" },
];

const MAX_WORKFLOWS = 10;
const UNIT_MINUTES = { minutes: 1, hours: 60, days: 1440 } as const;
type WorkflowUnit = keyof typeof UNIT_MINUTES;
const TOKENS_PLACEHOLDER =
  "Tokens: {{inviteeName}} {{hostName}} {{eventTitle}} {{startTime}} {{meetingUrl}} {{rescheduleUrl}} {{cancelUrl}}";

/** Editing form of a WorkflowStep: offsetMin decomposed into amount/unit/timing. */
interface WorkflowDraft {
  id: string;
  amount: string;
  unit: WorkflowUnit;
  timing: "before" | "after";
  recipient: WorkflowStep["recipient"];
  subject: string;
  body: string;
}

function toWorkflowDraft(s: WorkflowStep): WorkflowDraft {
  const abs = Math.abs(s.offsetMin);
  const unit: WorkflowUnit = abs % 1440 === 0 ? "days" : abs % 60 === 0 ? "hours" : "minutes";
  return {
    id: s.id, amount: String(abs / UNIT_MINUTES[unit]), unit,
    timing: s.offsetMin < 0 ? "before" : "after",
    recipient: s.recipient, subject: s.subject, body: s.body,
  };
}

/** Slugify a title into a URL-safe slug: lowercase, runs of non-alphanumerics
 *  collapse to a single hyphen, ends trimmed. Matches the slug rule (^[a-z0-9-]+$). */
function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

/** Lenient sanitize for a manually-typed slug: lowercase + invalid chars → hyphen,
 *  but no trim/collapse so hyphens can be typed mid-word. */
function sanitizeSlug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9-]+/g, "-");
}

export interface EventTypeEditorProps {
  api: AdminApiClient;
  existing: EventType | null;
  onSaved: (et: EventType) => void;
}

export function EventTypeEditor({ api, existing, onSaved }: EventTypeEditorProps) {
  const save = useSaveEventType(api);
  const me = useMe(api);
  const staff = useUsers(api).data ?? [];
  // Only consulted for the Zoom "(not configured)" hint — default true so the
  // hint never flashes while the query is loading.
  const zoomConfigured = useCalendars(api).data?.zoomConfigured ?? true;
  const [title, setTitle] = useState(existing?.title ?? "");
  const [slug, setSlug] = useState(existing?.slug ?? "");
  // Auto-derive the slug from the title for NEW event types, until the user edits
  // the slug themselves. An existing slug is a live public URL — never auto-change it.
  const [slugEdited, setSlugEdited] = useState(existing != null);
  const [policy, setPolicy] = useState<BookingPolicy>(existing?.policy ?? "ONE_ON_ONE");
  const [duration, setDuration] = useState(String(existing?.durationMinutes ?? 30));
  const [locationType, setLocationType] = useState(existing?.location.type ?? "phone");
  const [bufferBefore, setBufferBefore] = useState(String(existing?.bufferBefore ?? 0));
  const [bufferAfter, setBufferAfter] = useState(String(existing?.bufferAfter ?? 0));
  const [minNotice, setMinNotice] = useState(String(existing?.minNotice ?? 0));
  const [granularity, setGranularity] = useState(String(existing?.granularity ?? 30));
  const [maxPerDay, setMaxPerDay] = useState(existing?.maxPerDay != null ? String(existing.maxPerDay) : "");
  const [redirectUrl, setRedirectUrl] = useState(existing?.redirectUrl ?? "");
  const [questions, setQuestions] = useState<IntakeQuestion[]>(existing?.questions ?? []);
  const [workflows, setWorkflows] = useState<WorkflowDraft[]>(() => (existing?.workflows ?? []).map(toWorkflowDraft));
  const [hostSlugs, setHostSlugs] = useState<string[]>(existing?.hostSlugs ?? []);
  const [error, setError] = useState<string | null>(null);
  // Only ROUND_ROBIN/COLLECTIVE events take hosts beyond the owner.
  const multiHost = policy === "ROUND_ROBIN" || policy === "COLLECTIVE";

  function toggleHost(slug: string, checked: boolean) {
    setHostSlugs((hs) => (checked ? [...hs, slug] : hs.filter((s) => s !== slug)));
  }

  function addQuestion() {
    setQuestions((qs) => [...qs, { id: crypto.randomUUID(), label: "", type: "text", required: false }]);
  }
  function updateQuestion(i: number, patch: Partial<IntakeQuestion>) {
    setQuestions((qs) => qs.map((q, idx) => (idx === i ? { ...q, ...patch } : q)));
  }
  function removeQuestion(i: number) {
    setQuestions((qs) => qs.filter((_, idx) => idx !== i));
  }

  function addWorkflow() {
    setWorkflows((ws) => [...ws, {
      id: crypto.randomUUID(), amount: "30", unit: "minutes", timing: "before",
      recipient: "invitee", subject: "", body: "",
    }]);
  }
  function updateWorkflow(i: number, patch: Partial<WorkflowDraft>) {
    setWorkflows((ws) => ws.map((w, idx) => (idx === i ? { ...w, ...patch } : w)));
  }
  function removeWorkflow(i: number) {
    setWorkflows((ws) => ws.filter((_, idx) => idx !== i));
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) { setError("Title is required."); return; }
    if (!/^[a-z0-9-]+$/.test(slug)) { setError("Slug must be lowercase letters, numbers, hyphens."); return; }
    const redirect = redirectUrl.trim();
    if (redirect && !redirect.startsWith("https://")) { setError("Redirect URL must be https."); return; }
    setError(null);
    const input: EventTypeInput = {
      slug, title: title.trim(), policy, durationMinutes: Number(duration),
      bufferBefore: bufferBefore.trim() ? Number(bufferBefore) : 0,
      bufferAfter: bufferAfter.trim() ? Number(bufferAfter) : 0,
      minNotice: minNotice.trim() ? Number(minNotice) : 0,
      granularity: granularity.trim() ? Number(granularity) : 30,
      maxPerDay: maxPerDay.trim() ? Number(maxPerDay) : null,
      redirectUrl: redirect || null,
      capacity: policy === "GROUP" ? (existing?.capacity ?? 1) : null,
      location: { type: locationType },
      // The owner is always a host server-side — send only the additional hosts.
      hostSlugs: multiHost ? hostSlugs.filter((s) => s !== me.data?.slug) : [],
      questions: questions
        .map((q) => {
          const cleaned: IntakeQuestion = { id: q.id, label: q.label.trim(), type: q.type, required: q.required };
          if (q.type === "select") cleaned.options = (q.options ?? []).map((o) => o.trim()).filter(Boolean);
          return cleaned;
        })
        .filter((q) => q.label && (q.type !== "select" || (q.options?.length ?? 0) > 0)),
      workflows: workflows
        .map((w): WorkflowStep => ({
          id: w.id,
          offsetMin: Number(w.amount || 0) * UNIT_MINUTES[w.unit] * (w.timing === "before" ? -1 : 1),
          recipient: w.recipient, subject: w.subject.trim(), body: w.body.trim(),
        }))
        .filter((w) => w.subject && w.body),
    };
    save.mutate({ id: existing?.id, input }, {
      onSuccess: (et) => onSaved(et as EventType),
      onError: (err) => setError(/409/.test(String(err))
        ? "That slug is already in use — pick another."
        : "Could not save — check field values."),
    });
  }

  return (
    <form onSubmit={submit} className="page-pad">
      <PageHeader
        title={existing ? "Edit event type" : "New event type"}
        lede="Define how invitees book this meeting — its details, scheduling guardrails, intake questions, and automated emails."
        actions={
          <button type="submit" className="btn-primary" disabled={save.isPending}>Save</button>
        }
      />

      {error && <p className="error">{error}</p>}

      <div className="stack-4">
      {/* ── Basics ─────────────────────────────────────────── */}
      <section className="card card-pad-lg">
        <div className="section-head"><h2>Basics</h2></div>
        <div className="field"><label htmlFor="title">Title</label>
          <input id="title" value={title} onChange={(e) => {
            const v = e.target.value;
            setTitle(v);
            if (!slugEdited) setSlug(slugify(v)); // mirror into the slug until it's hand-edited
          }} /></div>
        <div className="field"><label htmlFor="slug">Slug</label>
          <input id="slug" value={slug} onChange={(e) => { setSlugEdited(true); setSlug(sanitizeSlug(e.target.value)); }} />
          <p className="muted" style={{ margin: "var(--s-1) 0 0", fontSize: 13 }}>The public booking link ends with this — auto-filled as you type.</p></div>
        <div className="field"><label htmlFor="policy">Type</label>
          <select id="policy" value={policy} onChange={(e) => setPolicy(e.target.value as BookingPolicy)}>
            {POLICIES.map((p) => <option key={p} value={p}>{p}</option>)}
          </select></div>
        <div className="field"><label htmlFor="duration">Duration (minutes)</label>
          <input id="duration" type="number" value={duration} onChange={(e) => setDuration(e.target.value)} /></div>
        <div className="field"><label htmlFor="location">Location</label>
          <select id="location" value={locationType} onChange={(e) => setLocationType(e.target.value)}>
            <option value="phone">Phone</option>
            <option value="teams">Microsoft Teams</option>
            <option value="google_meet">Google Meet</option>
            <option value="zoom">{zoomConfigured ? "Zoom" : "Zoom (not configured)"}</option>
            <option value="in-person">In person</option>
          </select>
          {locationType === "zoom" && !zoomConfigured && (
            <p className="muted" style={{ margin: "var(--s-1) 0 0", fontSize: 13 }}>
              Zoom is not configured on the server — bookings will confirm without a meeting link until the ZOOM_* credentials are set.
            </p>
          )}</div>
      </section>

      {/* ── Hosts (round-robin/collective only) ────────────── */}
      {multiHost && (
        <section className="card card-pad-lg">
          <div className="section-head"><h2>Hosts</h2></div>
          <p className="muted" style={{ margin: "0 0 var(--s-3)", fontSize: 13 }}>
            {policy === "ROUND_ROBIN"
              ? "Bookings rotate among the checked hosts — whoever's available."
              : "Every checked host must be free for a slot to be bookable."}
          </p>
          {staff.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>No staff to pick from yet — teammates appear after their first sign-in.</p>
          ) : (
            <div className="stack-4">
              {staff.map((u) => {
                const isOwner = u.slug === me.data?.slug;
                return (
                  <label key={u.id} className="row" style={{ fontSize: 14, fontWeight: 600, color: "var(--fg-secondary)" }}>
                    <input type="checkbox" aria-label={`Host ${u.displayName}`} style={{ width: "auto" }}
                      checked={isOwner || hostSlugs.includes(u.slug)} disabled={isOwner}
                      onChange={(e) => toggleHost(u.slug, e.target.checked)} />
                    {u.displayName}{isOwner ? " (you — always a host)" : ""}
                  </label>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* ── Scheduling limits ──────────────────────────────── */}
      <section className="card card-pad-lg">
        <div className="section-head"><h2>Scheduling limits</h2></div>
        <div className="field"><label htmlFor="buffer-before">Buffer before (min)</label>
          <input id="buffer-before" type="number" min="0" value={bufferBefore} onChange={(e) => setBufferBefore(e.target.value)} /></div>
        <div className="field"><label htmlFor="buffer-after">Buffer after (min)</label>
          <input id="buffer-after" type="number" min="0" value={bufferAfter} onChange={(e) => setBufferAfter(e.target.value)} /></div>
        <div className="field"><label htmlFor="min-notice">Minimum notice (min)</label>
          <input id="min-notice" type="number" min="0" value={minNotice} onChange={(e) => setMinNotice(e.target.value)} /></div>
        <div className="field"><label htmlFor="granularity">Slot increment (min)</label>
          <input id="granularity" type="number" min="5" value={granularity} onChange={(e) => setGranularity(e.target.value)} /></div>
        <div className="field"><label htmlFor="max-per-day">Max bookings per day</label>
          <input id="max-per-day" type="number" min="1" value={maxPerDay} onChange={(e) => setMaxPerDay(e.target.value)} /></div>
        <div className="field"><label htmlFor="redirect-url">Redirect after booking (URL)</label>
          <input id="redirect-url" value={redirectUrl} onChange={(e) => setRedirectUrl(e.target.value)} /></div>
      </section>

      {/* ── Intake questions ───────────────────────────────── */}
      <section className="card card-pad-lg">
        <div className="section-head">
          <h2>Intake questions</h2>
          <button type="button" className="btn-secondary" onClick={addQuestion}>
            <PlusIcon size={16} /> Add question
          </button>
        </div>
        {questions.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>No questions yet — invitees just pick a time.</p>
        ) : (
          <div className="stack-4">
            {questions.map((q, i) => (
              <div key={q.id} className="card" style={{ background: "var(--surface-sunken)" }}>
                <div className="field" style={{ marginBottom: "var(--s-3)" }}>
                  <label htmlFor={`question-${q.id}`}>Question {i + 1}</label>
                  <input id={`question-${q.id}`} value={q.label} onChange={(e) => updateQuestion(i, { label: e.target.value })} />
                </div>
                <div className="field" style={{ marginBottom: "var(--s-3)" }}>
                  <label htmlFor={`question-${q.id}-type`}>Question {i + 1} type</label>
                  <select id={`question-${q.id}-type`} aria-label={`Question ${i + 1} type`} value={q.type}
                    onChange={(e) => updateQuestion(i, { type: e.target.value as IntakeQuestion["type"] })}>
                    {QUESTION_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                  </select>
                </div>
                {q.type === "select" && (
                  <div className="field" style={{ marginBottom: "var(--s-3)" }}>
                    <label htmlFor={`question-${q.id}-options`}>Question {i + 1} options</label>
                    <input id={`question-${q.id}-options`} aria-label={`Question ${i + 1} options`} placeholder="Comma-separated options"
                      value={(q.options ?? []).join(",")} onChange={(e) => updateQuestion(i, { options: e.target.value.split(",") })} />
                  </div>
                )}
                <div className="row-between">
                  <label className="row" style={{ fontSize: 14, fontWeight: 600, color: "var(--fg-secondary)" }}>
                    <input type="checkbox" aria-label={`Question ${i + 1} required`} checked={q.required}
                      style={{ width: "auto" }}
                      onChange={(e) => updateQuestion(i, { required: e.target.checked })} /> Required
                  </label>
                  <button type="button" className="btn-ghost-danger" onClick={() => removeQuestion(i)}>
                    <TrashIcon size={14} /> Remove
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* ── Workflow emails ────────────────────────────────── */}
      <section className="card card-pad-lg">
        <div className="section-head">
          <h2>Workflow emails</h2>
          <button type="button" className="btn-secondary" onClick={addWorkflow} disabled={workflows.length >= MAX_WORKFLOWS}>
            <PlusIcon size={16} /> Add workflow email
          </button>
        </div>
        {workflows.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>No automated emails — add one to remind or follow up with invitees.</p>
        ) : (
          <div className="stack-4">
            {workflows.map((w, i) => (
              <div key={w.id} className="card" style={{ background: "var(--surface-sunken)" }}>
                <div className="section-head" style={{ margin: "0 0 var(--s-3)" }}>
                  <h2>Workflow {i + 1}</h2>
                  <button type="button" className="btn-ghost-danger" onClick={() => removeWorkflow(i)}>
                    <TrashIcon size={14} /> Remove
                  </button>
                </div>
                <div className="toolbar" style={{ marginBottom: "var(--s-4)" }}>
                  <input type="number" min="0" aria-label={`Workflow ${i + 1} amount`} value={w.amount}
                    style={{ width: 80 }}
                    onChange={(e) => updateWorkflow(i, { amount: e.target.value })} />
                  <select aria-label={`Workflow ${i + 1} unit`} value={w.unit} style={{ width: "auto" }}
                    onChange={(e) => updateWorkflow(i, { unit: e.target.value as WorkflowUnit })}>
                    <option value="minutes">minutes</option><option value="hours">hours</option><option value="days">days</option>
                  </select>
                  <select aria-label={`Workflow ${i + 1} timing`} value={w.timing} style={{ width: "auto" }}
                    onChange={(e) => updateWorkflow(i, { timing: e.target.value as WorkflowDraft["timing"] })}>
                    <option value="before">before start</option><option value="after">after start</option>
                  </select>
                  <select aria-label={`Workflow ${i + 1} recipient`} value={w.recipient} style={{ width: "auto" }}
                    onChange={(e) => updateWorkflow(i, { recipient: e.target.value as WorkflowStep["recipient"] })}>
                    <option value="invitee">Invitee</option><option value="host">Host</option>
                  </select>
                </div>
                <div className="field" style={{ marginBottom: "var(--s-3)" }}>
                  <label htmlFor={`workflow-${w.id}-subject`}>Workflow {i + 1} subject</label>
                  <input id={`workflow-${w.id}-subject`} aria-label={`Workflow ${i + 1} subject`} placeholder="Subject" maxLength={200} value={w.subject}
                    onChange={(e) => updateWorkflow(i, { subject: e.target.value })} />
                </div>
                <div className="field" style={{ marginBottom: 0 }}>
                  <label htmlFor={`workflow-${w.id}-body`}>Workflow {i + 1} body</label>
                  <textarea id={`workflow-${w.id}-body`} aria-label={`Workflow ${i + 1} body`} placeholder={TOKENS_PLACEHOLDER} maxLength={5000} rows={4} value={w.body}
                    onChange={(e) => updateWorkflow(i, { body: e.target.value })} />
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
      </div>
    </form>
  );
}
