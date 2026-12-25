import { useState, type FormEvent } from "react";
import type { AdminApiClient, RoutingForm, RoutingFormInput } from "../../api/admin.js";
import type { IntakeQuestion } from "../../api/types.js";
import type { RoutingRule, RoutingCondition, RoutingDestination, RoutingFallback } from "@cadence/shared";
import { useMyEventTypes, useSaveRoutingForm } from "../../api/adminQueries.js";
import { PageHeader } from "../../components/AppShell.js";
import { PlusIcon } from "../../components/icons.js";

const QUESTION_TYPES: { value: IntakeQuestion["type"]; label: string }[] = [
  { value: "text", label: "Short text" },
  { value: "textarea", label: "Long text" },
  { value: "select", label: "Dropdown" },
];

/** Editing form of a routing rule: destination decomposed into kind + the two possible targets. */
interface RuleDraft {
  id: string;
  conditions: RoutingCondition[];
  destKind: "event-type" | "url";
  destEventTypeId: string;
  destUrl: string;
}

function toRuleDraft(r: RoutingRule): RuleDraft {
  const d = r.destination;
  const eventTypeId = "eventTypeId" in d ? d.eventTypeId : "";
  const url = "url" in d ? d.url : "";
  return {
    id: r.id,
    conditions: r.conditions,
    destKind: "eventTypeId" in d ? "event-type" : "url",
    destEventTypeId: eventTypeId,
    destUrl: url,
  };
}

function fallbackKindOf(f: RoutingFallback | null): "url" | "message" {
  return f && "url" in f ? "url" : "message";
}
function fallbackValueOf(f: RoutingFallback | null): string {
  if (!f) return "";
  return "url" in f ? f.url : f.message;
}

export interface RoutingFormEditorProps {
  api: AdminApiClient;
  existing: RoutingForm | null;
  onSaved: (form: RoutingForm) => void;
}

export function RoutingFormEditor({ api, existing, onSaved }: RoutingFormEditorProps) {
  const save = useSaveRoutingForm(api);
  const eventTypes = useMyEventTypes(api);
  const [title, setTitle] = useState(existing?.title ?? "");
  const [slug, setSlug] = useState(existing?.slug ?? "");
  const [questions, setQuestions] = useState<IntakeQuestion[]>(existing?.questions ?? []);
  const [rules, setRules] = useState<RuleDraft[]>(() => (existing?.rules ?? []).map(toRuleDraft));
  const [fallbackKind, setFallbackKind] = useState<"url" | "message">(fallbackKindOf(existing?.fallback ?? null));
  const [fallbackValue, setFallbackValue] = useState(fallbackValueOf(existing?.fallback ?? null));
  const [error, setError] = useState<string | null>(null);

  function addQuestion() {
    setQuestions((qs) => [...qs, { id: crypto.randomUUID(), label: "", type: "text", required: false }]);
  }
  function updateQuestion(i: number, patch: Partial<IntakeQuestion>) {
    setQuestions((qs) => qs.map((q, idx) => (idx === i ? { ...q, ...patch } : q)));
  }
  function removeQuestion(i: number) {
    setQuestions((qs) => qs.filter((_, idx) => idx !== i));
  }

  function addRule() {
    setRules((rs) => [...rs, { id: crypto.randomUUID(), conditions: [], destKind: "event-type", destEventTypeId: "", destUrl: "" }]);
  }
  function updateRule(i: number, patch: Partial<RuleDraft>) {
    setRules((rs) => rs.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  }
  function removeRule(i: number) {
    setRules((rs) => rs.filter((_, idx) => idx !== i));
  }
  function addCondition(ri: number) {
    updateRule(ri, { conditions: [...rules[ri]!.conditions, { questionId: "", equals: "" }] });
  }
  function updateCondition(ri: number, ci: number, patch: Partial<RoutingCondition>) {
    updateRule(ri, { conditions: rules[ri]!.conditions.map((c, idx) => (idx === ci ? { ...c, ...patch } : c)) });
  }
  function removeCondition(ri: number, ci: number) {
    updateRule(ri, { conditions: rules[ri]!.conditions.filter((_, idx) => idx !== ci) });
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) { setError("Title is required."); return; }
    if (!/^[a-z0-9-]+$/.test(slug)) { setError("Slug must be lowercase letters, numbers, hyphens."); return; }
    const cleanQuestions: IntakeQuestion[] = questions
      .map((q) => {
        const cleaned: IntakeQuestion = { id: q.id, label: q.label.trim(), type: q.type, required: q.required };
        if (q.type === "select") cleaned.options = (q.options ?? []).map((o) => o.trim()).filter(Boolean);
        return cleaned;
      })
      .filter((q) => q.label && (q.type !== "select" || (q.options?.length ?? 0) > 0));
    const cleanRules: RoutingRule[] = rules
      .map((r): RoutingRule => {
        const destination: RoutingDestination = r.destKind === "url"
          ? { url: r.destUrl.trim() }
          : { eventTypeId: r.destEventTypeId };
        return {
          id: r.id,
          conditions: r.conditions
            .map((c) => ({ questionId: c.questionId, equals: c.equals.trim() }))
            .filter((c) => c.questionId && c.equals),
          destination,
        };
      })
      .filter((r) => ("url" in r.destination ? r.destination.url.startsWith("https://") : !!r.destination.eventTypeId));
    const fv = fallbackValue.trim();
    let fallback: RoutingFallback | null = null;
    if (fallbackKind === "url" && fv) {
      if (!fv.startsWith("https://")) { setError("Fallback URL must be https."); return; }
      fallback = { url: fv };
    } else if (fallbackKind === "message" && fv) {
      fallback = { message: fv };
    }
    setError(null);
    const input: RoutingFormInput = {
      slug, title: title.trim(), questions: cleanQuestions, rules: cleanRules, fallback,
    };
    save.mutate({ id: existing?.id, input }, {
      onSuccess: (form) => onSaved(form as RoutingForm),
      onError: (err) => setError(/409/.test(String(err))
        ? "That slug is already in use — pick another."
        : "Could not save — check field values."),
    });
  }

  return (
    <div className="page-pad">
      <PageHeader
        title={existing ? "Edit routing form" : "New routing form"}
        lede="Collect a few answers, branch on them, and send each visitor where they belong."
        actions={
          <button type="submit" form="routing-form" className="btn-primary" disabled={save.isPending}>Save</button>
        }
      />

      <form id="routing-form" onSubmit={submit} className="stack-4">
        {error && <p className="error">{error}</p>}

        <section className="card card-pad-lg">
          <div className="section-head" style={{ marginTop: 0 }}><h2>Form basics</h2></div>
          <div className="field"><label htmlFor="title">Title</label>
            <input id="title" value={title} onChange={(e) => setTitle(e.target.value)} /></div>
          <div className="field" style={{ marginBottom: 0 }}><label htmlFor="slug">Slug</label>
            <input id="slug" value={slug} onChange={(e) => setSlug(e.target.value)} placeholder="lowercase-with-hyphens" /></div>
        </section>

        <section className="card card-pad-lg">
          <div className="section-head" style={{ marginTop: 0 }}><h2>Questions</h2></div>
          {questions.length === 0 && (
            <p className="muted">No questions yet. Add the fields a visitor will answer.</p>
          )}
          {questions.map((q, i) => (
            <div key={q.id} className="card" style={{ marginBottom: "var(--s-3)" }}>
              <div className="field">
                <label htmlFor={`question-${q.id}`}>Question {i + 1}</label>
                <input id={`question-${q.id}`} value={q.label} onChange={(e) => updateQuestion(i, { label: e.target.value })} />
              </div>
              <div className="field">
                <label htmlFor={`question-${q.id}-type`}>Answer type</label>
                <select id={`question-${q.id}-type`} aria-label={`Question ${i + 1} type`} value={q.type}
                  onChange={(e) => updateQuestion(i, { type: e.target.value as IntakeQuestion["type"] })}>
                  {QUESTION_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                </select>
              </div>
              {q.type === "select" && (
                <div className="field">
                  <label htmlFor={`question-${q.id}-options`}>Options</label>
                  <input id={`question-${q.id}-options`} aria-label={`Question ${i + 1} options`} placeholder="Comma-separated options"
                    value={(q.options ?? []).join(",")} onChange={(e) => updateQuestion(i, { options: e.target.value.split(",") })} />
                </div>
              )}
              <div className="row-between" style={{ marginTop: "var(--s-1)" }}>
                <label className="row" style={{ gap: "var(--s-2)" }}>
                  <input type="checkbox" aria-label={`Question ${i + 1} required`} checked={q.required}
                    onChange={(e) => updateQuestion(i, { required: e.target.checked })} style={{ width: "auto" }} /> Required
                </label>
                <button type="button" className="btn-ghost-danger" onClick={() => removeQuestion(i)}>Remove</button>
              </div>
            </div>
          ))}
          <button type="button" className="btn-secondary" onClick={addQuestion}>
            <PlusIcon size={16} /> Add question
          </button>
        </section>

        <section className="card card-pad-lg">
          <div className="section-head" style={{ marginTop: 0 }}><h2>Rules</h2></div>
          <p className="muted">The first rule whose conditions all match decides where the visitor is routed.</p>
          {rules.length === 0 && (
            <p className="muted">No rules yet. Add a rule to branch on a visitor's answers.</p>
          )}
          {rules.map((r, ri) => (
            <div key={r.id} className="card" style={{ marginBottom: "var(--s-4)" }}>
              <div className="row-between" style={{ alignItems: "flex-start", marginBottom: "var(--s-3)" }}>
                <h3 style={{ margin: 0 }}>Rule {ri + 1}</h3>
                <button type="button" className="btn-ghost-danger" onClick={() => removeRule(ri)}>Remove rule</button>
              </div>

              <div className="section-head" style={{ marginTop: 0 }}><h2>When all of these match</h2></div>
              {r.conditions.length === 0 && (
                <p className="muted">No conditions — this rule always matches.</p>
              )}
              {r.conditions.map((c, ci) => {
                const q = questions.find((qq) => qq.id === c.questionId);
                return (
                  <div key={ci} className="field">
                    <label htmlFor={`rule-${r.id}-cond-${ci}-q`}>Condition {ci + 1}</label>
                    <div className="row" style={{ gap: "var(--s-2)", alignItems: "flex-start", flexWrap: "wrap" }}>
                      <select id={`rule-${r.id}-cond-${ci}-q`} aria-label={`Rule ${ri + 1} condition ${ci + 1} question`} value={c.questionId}
                        onChange={(e) => updateCondition(ri, ci, { questionId: e.target.value, equals: "" })}
                        style={{ flex: 1, minWidth: "160px" }}>
                        <option value="">Select a question…</option>
                        {questions.map((qq) => <option key={qq.id} value={qq.id}>{qq.label || "(untitled)"}</option>)}
                      </select>
                      {q?.type === "select" ? (
                        <select aria-label={`Rule ${ri + 1} condition ${ci + 1} equals`} value={c.equals}
                          onChange={(e) => updateCondition(ri, ci, { equals: e.target.value })}
                          style={{ flex: 1, minWidth: "160px" }}>
                          <option value="">Select an answer…</option>
                          {(q.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
                        </select>
                      ) : (
                        <input aria-label={`Rule ${ri + 1} condition ${ci + 1} equals`} placeholder="equals…"
                          value={c.equals} onChange={(e) => updateCondition(ri, ci, { equals: e.target.value })}
                          style={{ flex: 1, minWidth: "160px" }} />
                      )}
                      <button type="button" className="btn-ghost-danger" onClick={() => removeCondition(ri, ci)}>Remove</button>
                    </div>
                  </div>
                );
              })}
              <button type="button" className="btn-secondary" onClick={() => addCondition(ri)}>
                <PlusIcon size={16} /> Add condition
              </button>

              <div className="section-head"><h2>Then route to</h2></div>
              <div className="field" style={{ marginBottom: 0 }}>
                <label htmlFor={`rule-${r.id}-dest-kind`}>Destination</label>
                <select id={`rule-${r.id}-dest-kind`} aria-label={`Rule ${ri + 1} destination type`} value={r.destKind}
                  onChange={(e) => updateRule(ri, { destKind: e.target.value as RuleDraft["destKind"] })}>
                  <option value="event-type">Event type</option>
                  <option value="url">External URL</option>
                </select>
                {r.destKind === "event-type" ? (
                  <select aria-label={`Rule ${ri + 1} destination event type`} value={r.destEventTypeId}
                    onChange={(e) => updateRule(ri, { destEventTypeId: e.target.value })} style={{ marginTop: "var(--s-2)" }}>
                    <option value="">Select an event type…</option>
                    {eventTypes.data?.map((et) => <option key={et.id} value={et.id}>{et.title}</option>)}
                  </select>
                ) : (
                  <input aria-label={`Rule ${ri + 1} destination url`} placeholder="https://…"
                    value={r.destUrl} onChange={(e) => updateRule(ri, { destUrl: e.target.value })} style={{ marginTop: "var(--s-2)" }} />
                )}
              </div>
            </div>
          ))}
          <button type="button" className="btn-secondary" onClick={addRule}>
            <PlusIcon size={16} /> Add rule
          </button>
        </section>

        <section className="card card-pad-lg">
          <div className="section-head" style={{ marginTop: 0 }}><h2>Fallback</h2></div>
          <p className="muted">Where to send visitors when no rule matches.</p>
          <div className="field" style={{ marginBottom: 0 }}>
            <label htmlFor="fallback-kind">When nothing matches</label>
            <select id="fallback-kind" value={fallbackKind}
              onChange={(e) => setFallbackKind(e.target.value as "url" | "message")}>
              <option value="message">Show a message</option>
              <option value="url">Redirect to a URL</option>
            </select>
            {fallbackKind === "url" ? (
              <input aria-label="Fallback URL" placeholder="https://…"
                value={fallbackValue} onChange={(e) => setFallbackValue(e.target.value)} style={{ marginTop: "var(--s-2)" }} />
            ) : (
              <textarea aria-label="Fallback message" placeholder="Sorry, we're not a fit right now."
                value={fallbackValue} onChange={(e) => setFallbackValue(e.target.value)} style={{ marginTop: "var(--s-2)" }} />
            )}
          </div>
        </section>
      </form>
    </div>
  );
}
