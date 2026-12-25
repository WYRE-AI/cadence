import { useState, type FormEvent } from "react";
import type { ApiClient } from "../api/client.js";
import { useRoutingForm, useEvaluateRoutingForm } from "../api/queries.js";
import { Spinner } from "../components/Spinner.js";
import { PublicShell } from "../components/PublicShell.js";
import { RouteIcon, CheckIcon } from "../components/icons.js";

/** Navigate to an external routing destination, but only over https. The server
 *  already enforces https-only destination URLs (shared `httpsUrl` zod), so this
 *  is defense-in-depth: never feed a non-https scheme (e.g. `javascript:`) to
 *  `window.location.assign`, which would otherwise execute as script. */
export function redirectToHttps(
  url: string,
  assign: (u: string) => void = (u) => window.location.assign(u),
): void {
  try {
    if (new URL(url).protocol === "https:") assign(url);
  } catch {
    // malformed URL — drop silently; the server schema should have rejected it.
  }
}

export interface RoutingFormPageProps {
  api: ApiClient;
  userSlug: string;
  formSlug: string;
  /** testable seam — defaults to navigating to the matched event type's booking page */
  onNavigate?: (path: string) => void;
  /** testable seam — defaults to window.location.assign for external-url destinations */
  onRedirect?: (url: string) => void;
}

export function RoutingFormPage({
  api,
  userSlug,
  formSlug,
  onNavigate = (path) => { window.location.assign(path); },
  onRedirect = redirectToHttps,
}: RoutingFormPageProps) {
  const form = useRoutingForm(api, userSlug, formSlug);
  const evaluate = useEvaluateRoutingForm(api, userSlug, formSlug);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  if (form.isLoading) {
    return (
      <PublicShell>
        <Spinner />
      </PublicShell>
    );
  }

  if (form.isError || !form.data) {
    return (
      <PublicShell>
        <div className="page-narrow">
          <div className="card card-pad-lg">
            <h1>Form not found</h1>
            <p className="muted">We couldn't find that form — it may have been removed.</p>
            <a href="/">Go home</a>
          </div>
        </div>
      </PublicShell>
    );
  }

  const data = form.data;

  function setAnswer(questionId: string, value: string) {
    setAnswers((prev) => ({ ...prev, [questionId]: value }));
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    for (const q of data.questions) {
      if (q.required && !(answers[q.id] ?? "").trim()) { setError(`Please answer: ${q.label}`); return; }
    }
    setError(null);
    const answerList = data.questions
      .map((q) => ({ questionId: q.id, answer: (answers[q.id] ?? "").trim() }))
      .filter((a) => a.answer);
    evaluate.mutate(answerList, {
      onSuccess: (result) => {
        if (result.kind === "event-type") onNavigate(`/${userSlug}/${result.slug}`);
        else if (result.kind === "url") onRedirect(result.url);
        else setMessage(result.text);
      },
      onError: () => setError("Something went wrong. Please try again."),
    });
  }

  return (
    <PublicShell>
      <div className="page-narrow">
        <div className="row" style={{ marginBottom: "var(--s-6)", gap: "var(--s-3)" }}>
          <span
            aria-hidden
            style={{
              width: 40, height: 40, borderRadius: "var(--r-lg)", flexShrink: 0,
              background: "var(--cadence-cyan-tint)", color: "var(--cadence-cyan)",
              display: "grid", placeItems: "center",
            }}
          >
            <RouteIcon size={22} />
          </span>
          <h1 style={{ margin: 0 }}>{data.title}</h1>
        </div>

        {message !== null ? (
          <div className="card card-pad-lg">
            <div
              aria-hidden
              style={{
                width: 44, height: 44, borderRadius: "var(--r-lg)",
                background: "#E8F6EF", color: "var(--success)",
                display: "grid", placeItems: "center", marginBottom: "var(--s-4)",
              }}
            >
              <CheckIcon size={24} />
            </div>
            <p style={{ marginBottom: 0, color: "var(--fg)", fontSize: 16 }}>{message}</p>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="card card-pad-lg">
            {data.questions.map((q) => (
              <div className="field" key={q.id}>
                <label htmlFor={`question-${q.id}`}>{q.required ? `${q.label} *` : q.label}</label>
                {q.type === "textarea" ? (
                  <textarea id={`question-${q.id}`} rows={3} value={answers[q.id] ?? ""} onChange={(e) => setAnswer(q.id, e.target.value)} />
                ) : q.type === "select" ? (
                  <select id={`question-${q.id}`} value={answers[q.id] ?? ""} onChange={(e) => setAnswer(q.id, e.target.value)}>
                    <option value="">Select…</option>
                    {(q.options ?? []).map((opt) => (
                      <option key={opt} value={opt}>{opt}</option>
                    ))}
                  </select>
                ) : (
                  <input id={`question-${q.id}`} value={answers[q.id] ?? ""} onChange={(e) => setAnswer(q.id, e.target.value)} />
                )}
              </div>
            ))}
            {error && <p className="error">{error}</p>}
            <button type="submit" className="btn-primary" disabled={evaluate.isPending}>Continue</button>
          </form>
        )}
      </div>
    </PublicShell>
  );
}
