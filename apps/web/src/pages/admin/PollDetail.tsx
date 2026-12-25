import { useState } from "react";
import { DateTime } from "luxon";
import type { AdminApiClient } from "../../api/admin.js";
import { usePoll, useFinalizePoll, useCancelPoll } from "../../api/adminQueries.js";
import { Spinner } from "../../components/Spinner.js";
import { PageHeader } from "../../components/AppShell.js";
import { CopyIcon, CheckIcon } from "../../components/icons.js";
import { formatSlotTime, formatDayHeading } from "../../lib/time.js";

export interface PollDetailProps {
  api: AdminApiClient;
  pollId: string;
  timezone: string;
}

const FINALIZE_ERRORS: Record<string, string> = {
  slot_taken: "That slot was booked in the meantime — pick another option.",
  no_yes_votes: "Nobody voted yes on this option — pick another one.",
  poll_closed: "This poll is already closed.",
};

function optionLabel(startUtc: string, tz: string): string {
  const day = DateTime.fromISO(startUtc, { zone: "utc" }).setZone(tz).toISODate()!;
  return `${formatDayHeading(day)}, ${formatSlotTime(startUtc, tz)}`;
}

function statusClass(status: string): string {
  if (status === "open") return "badge is-open";
  if (status === "finalized") return "badge is-cyan";
  return "badge is-neutral";
}

export function PollDetail({ api, pollId, timezone }: PollDetailProps) {
  const q = usePoll(api, pollId);
  const finalize = useFinalizePoll(api);
  const cancel = useCancelPoll(api);
  const [optionError, setOptionError] = useState<{ optionId: string; message: string } | null>(null);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  if (q.isLoading) return <Spinner />;
  if (q.isError || !q.data) return <p className="error">Could not load this poll.</p>;
  const poll = q.data;
  const open = poll.status === "open";
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const publicLink = `${origin}/poll/${poll.id}`;

  function bookOption(optionId: string) {
    setOptionError(null);
    finalize.mutate({ id: pollId, optionId }, {
      onError: (err) => setOptionError({
        optionId,
        message: FINALIZE_ERRORS[err.message] ?? "Could not book this slot — try again.",
      }),
    });
  }

  function cancelPoll() {
    setCancelError(null);
    cancel.mutate(pollId, {
      onError: () => setCancelError("Could not cancel the poll — try again."),
    });
  }

  function copyLink() {
    void navigator.clipboard?.writeText(publicLink).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }

  return (
    <div className="page-pad">
      <PageHeader
        title={poll.title}
        actions={
          <>
            <span className={statusClass(poll.status)}>{poll.status}</span>
            {open && (
              <button className="btn-secondary" onClick={cancelPoll} disabled={cancel.isPending}>Cancel poll</button>
            )}
          </>
        }
      />
      {cancelError && <p className="error">{cancelError}</p>}

      <div className="card" style={{ marginBottom: "var(--s-8)" }}>
        <div className="section-head" style={{ margin: "0 0 var(--s-2)" }}>
          <h2>Voting link</h2>
        </div>
        <div className="row-between" style={{ gap: "var(--s-2)" }}>
          <a href={`/poll/${poll.id}`} style={{ fontFamily: "var(--font-mono)", fontSize: 14, wordBreak: "break-all" }}>{publicLink}</a>
          <button className="btn-secondary" onClick={copyLink}>
            {copied ? <CheckIcon size={16} /> : <CopyIcon size={16} />}
            {copied ? "Copied" : "Copy link"}
          </button>
        </div>
      </div>

      <div className="section-head"><h2>Votes</h2></div>
      <div className="list">
        {poll.options.map((o) => {
          const yes = o.votes.filter((v) => v.response === "yes").length;
          const maybe = o.votes.filter((v) => v.response === "maybe").length;
          const winner = poll.winningOptionId === o.id;
          return (
            <div key={o.id} className="list-row" style={{ alignItems: "flex-start", flexDirection: "column", gap: "var(--s-3)" }}>
              <div className="row-between" style={{ width: "100%", alignItems: "flex-start", gap: "var(--s-4)" }}>
                <div className="grow">
                  <div className="row-title">{optionLabel(o.start, timezone)}</div>
                  <div className="row" style={{ gap: "var(--s-2)", marginTop: "var(--s-2)", flexWrap: "wrap" }}>
                    {winner && <span className="badge is-cyan">Winner</span>}
                    <span className="chip">{yes} yes</span>
                    <span className="chip">{maybe} maybe</span>
                  </div>
                </div>
                {open && (
                  <button className="btn-primary" disabled={finalize.isPending}
                    onClick={() => bookOption(o.id)}>
                    Book this slot
                  </button>
                )}
              </div>
              {o.votes.length > 0 && (
                <ul className="stack-2" style={{ margin: 0, paddingLeft: "var(--s-4)", color: "var(--fg-secondary)", fontSize: 14 }}>
                  {o.votes.map((v) => (
                    <li key={`${v.email}-${o.id}`}>{v.name} — {v.response}</li>
                  ))}
                </ul>
              )}
              {optionError?.optionId === o.id && <p className="error" style={{ margin: 0, width: "100%" }}>{optionError.message}</p>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
