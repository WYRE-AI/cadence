import { useState, type FormEvent } from "react";
import { DateTime } from "luxon";
import type { ApiClient } from "../api/client.js";
import { PollClosedError } from "../api/client.js";
import { usePoll, useCastBallot } from "../api/queries.js";
import { Spinner } from "../components/Spinner.js";
import { PublicShell } from "../components/PublicShell.js";
import { CheckIcon } from "../components/icons.js";
import { formatDayHeading, formatSlotTime } from "../lib/time.js";
import type { PollOption, PollResponse, PollVoteSummary } from "../api/types.js";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RESPONSES: PollResponse[] = ["yes", "no", "maybe"];

export interface PollPageProps {
  api: ApiClient;
  pollId: string;
  timezone: string;
}

function optionLabel(option: PollOption, tz: string): string {
  const day = formatDayHeading(DateTime.fromISO(option.start, { zone: "utc" }).setZone(tz).toISODate()!);
  return `${day} · ${formatSlotTime(option.start, tz)} – ${formatSlotTime(option.end, tz)}`;
}

function Tally({ votes }: { votes: PollVoteSummary[] }) {
  if (votes.length === 0) {
    return <p className="muted" style={{ margin: 0, fontSize: 13 }}>No votes yet</p>;
  }
  const yes = votes.filter((v) => v.response === "yes").length;
  const maybe = votes.filter((v) => v.response === "maybe").length;
  const no = votes.filter((v) => v.response === "no").length;
  return (
    <div className="stack-2">
      <div className="row" style={{ gap: "var(--s-2)", flexWrap: "wrap" }}>
        <span className="badge is-open">{yes} yes</span>
        <span className="badge is-cyan">{maybe} maybe</span>
        {no > 0 && <span className="badge is-neutral">{no} no</span>}
      </div>
      <ul style={{ margin: 0, paddingLeft: "1.2em", color: "var(--fg-muted)", fontSize: 13 }}>
        {votes.map((v, i) => <li key={i}>{v.name} ({v.response})</li>)}
      </ul>
    </div>
  );
}

export function PollPage({ api, pollId, timezone }: PollPageProps) {
  const poll = usePoll(api, pollId);
  const castBallot = useCastBallot(api);
  const [responses, setResponses] = useState<Record<string, PollResponse>>({});
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);

  if (poll.isLoading) {
    return (
      <PublicShell>
        <Spinner />
      </PublicShell>
    );
  }

  if (poll.isError || !poll.data) {
    return (
      <PublicShell>
        <div className="page-narrow">
          <div className="card card-pad-lg">
            <h1>Poll not found</h1>
            <p className="muted">We couldn't find that poll — it may have been removed.</p>
            <a href="/">Go home</a>
          </div>
        </div>
      </PublicShell>
    );
  }

  const data = poll.data;
  const open = data.status === "open" && !submitted;

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) { setError("Please enter your name."); return; }
    if (!EMAIL.test(email)) { setError("Please enter a valid email address."); return; }
    setError(null);
    castBallot.mutate(
      {
        id: pollId,
        ballot: {
          voterName: name.trim(),
          voterEmail: email.trim(),
          // every option gets a response — unset selectors default to "no"
          votes: data.options.map((o) => ({ optionId: o.id, response: responses[o.id] ?? "no" })),
        },
      },
      {
        onSuccess: () => setSubmitted(true),
        onError: (err) => setError(err instanceof PollClosedError
          ? "This poll is no longer accepting votes."
          : "Something went wrong. Please try again."),
      },
    );
  }

  return (
    <PublicShell>
      <div className="page-narrow">
        <header style={{ marginBottom: "var(--s-6)" }}>
          <h1 style={{ marginBottom: "var(--s-2)" }}>{data.title}</h1>
          <p className="muted" style={{ marginBottom: "var(--s-3)" }}>
            {data.eventType.title} · {data.eventType.durationMinutes} min
          </p>
          <span className="chip">Times shown in {timezone}</span>
        </header>

        {data.status === "cancelled" && <p className="error">This poll was cancelled.</p>}
        {data.status === "finalized" && (
          <p className="muted">This poll has been finalized — voting is closed.</p>
        )}
        {submitted && (
          <div
            className="card"
            style={{
              display: "flex", alignItems: "center", gap: "var(--s-3)",
              marginBottom: "var(--s-4)", padding: "var(--s-4)",
              borderColor: "#BBE5D2", background: "#E8F6EF",
            }}
          >
            <span
              aria-hidden
              style={{
                width: 32, height: 32, borderRadius: "var(--r-md)", flexShrink: 0,
                background: "#fff", color: "var(--success)",
                display: "grid", placeItems: "center",
              }}
            >
              <CheckIcon size={18} />
            </span>
            <p style={{ margin: 0, color: "var(--fg)" }}>
              Thanks — your vote is in! Here's where the poll stands.
            </p>
          </div>
        )}
        {error && <p className="error">{error}</p>}

        <form onSubmit={handleSubmit}>
          {data.options.map((option) => {
            const isWinner = data.status === "finalized" && data.winningOptionId === option.id;
            return (
              <fieldset
                key={option.id}
                className="card"
                style={{
                  marginBottom: "var(--s-4)", padding: "var(--s-4)",
                  borderColor: isWinner ? "var(--cadence-cyan)" : undefined,
                  boxShadow: isWinner ? "0 0 0 1px var(--cadence-cyan)" : undefined,
                }}
              >
                <legend style={{ padding: "0 var(--s-2)", fontWeight: 700, color: "var(--fg)" }}>
                  {optionLabel(option, timezone)}
                  {isWinner && (
                    <span className="badge is-cyan" style={{ marginLeft: "var(--s-2)" }}>Booked</span>
                  )}
                </legend>
                <div style={{ marginTop: "var(--s-2)" }}>
                  <Tally votes={option.votes} />
                </div>
                {open && (
                  <div
                    role="radiogroup"
                    aria-label="Your response"
                    style={{ display: "flex", gap: "var(--s-2)", marginTop: "var(--s-4)", flexWrap: "wrap" }}
                  >
                    {RESPONSES.map((r) => {
                      const checked = (responses[option.id] ?? "no") === r;
                      return (
                        <label
                          key={r}
                          style={{
                            display: "inline-flex", alignItems: "center", gap: "var(--s-2)",
                            padding: "8px 14px", cursor: "pointer",
                            border: `1px solid ${checked ? "var(--cadence-cyan)" : "var(--border)"}`,
                            background: checked ? "var(--cadence-cyan-tint)" : "var(--surface)",
                            color: checked ? "var(--fg)" : "var(--fg-secondary)",
                            borderRadius: "var(--r-md)", fontSize: 14, fontWeight: 600,
                          }}
                        >
                          <input
                            type="radio"
                            name={`vote-${option.id}`}
                            value={r}
                            checked={checked}
                            onChange={() => setResponses((prev) => ({ ...prev, [option.id]: r }))}
                          />
                          {r.charAt(0).toUpperCase() + r.slice(1)}
                        </label>
                      );
                    })}
                  </div>
                )}
              </fieldset>
            );
          })}

          {open && (
            <div className="card card-pad-lg">
              <div className="field">
                <label htmlFor="voter-name">Name</label>
                <input id="voter-name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="voter-email">Email</label>
                <input id="voter-email" inputMode="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
              </div>
              <button type="submit" className="btn-primary" disabled={castBallot.isPending}>Submit Vote</button>
            </div>
          )}
        </form>
      </div>
    </PublicShell>
  );
}
