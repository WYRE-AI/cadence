import { useMemo, useState } from "react";
import { TrendIcon } from "../../components/icons.js";
import type { AdminApiClient, Analytics } from "../../api/admin.js";
import { useAnalytics, usePastBookings } from "../../api/adminQueries.js";
import { Spinner } from "../../components/Spinner.js";
import { PageHeader } from "../../components/AppShell.js";
import { PastBookings } from "./PastBookings.js";
import { defaultTimezone } from "../../lib/time.js";

export interface AnalyticsPageProps {
  api: AdminApiClient;
}

const PRESETS = [7, 30, 90] as const;
type Preset = (typeof PRESETS)[number];

const DAY_MS = 24 * 60 * 60 * 1000;

/** Resolve a preset (in days) to an ISO `{ from, to }` range ending now. */
function rangeForPreset(days: Preset): { from: string; to: string } {
  const to = new Date();
  const from = new Date(to.getTime() - days * DAY_MS);
  return { from: from.toISOString(), to: to.toISOString() };
}

function pct(rate: number | null): string {
  return rate === null ? "—" : `${Math.round(rate * 100)}%`;
}

function shortDay(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

interface BarRow { label: string; count: number; }

/** A labelled CSS-width bar list — the bar fills proportional to the row's share
 *  of the largest count, coloured with the brand cyan. No chart dependency. */
function BarList({ title, rows, emptyLabel }: { title: string; rows: BarRow[]; emptyLabel: string }) {
  const max = rows.reduce((m, r) => Math.max(m, r.count), 0);
  return (
    <section className="card stack-4" style={{ flex: 1, minWidth: 0 }}>
      <div className="section-head"><h2>{title}</h2></div>
      {rows.length === 0 ? (
        <p className="row-sub">{emptyLabel}</p>
      ) : (
        <div className="stack-4">
          {rows.map((r, i) => (
            <div key={`${r.label}-${i}`}>
              <div className="row-between" style={{ marginBottom: "var(--s-2)" }}>
                <span className="row-title" style={{ fontSize: 13 }}>{r.label}</span>
                <span className="chip">{r.count}</span>
              </div>
              <div
                role="presentation"
                style={{
                  width: "100%",
                  height: 8,
                  background: "var(--surface-sunken)",
                  borderRadius: "var(--r-sm)",
                  overflow: "hidden",
                }}
              >
                <div
                  style={{
                    width: `${max > 0 ? Math.max((r.count / max) * 100, 2) : 0}%`,
                    height: "100%",
                    background: "var(--cadence-cyan)",
                    borderRadius: "var(--r-sm)",
                  }}
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="card" style={{ flex: 1, minWidth: 140 }}>
      <div className="row-sub" style={{ marginTop: 0 }}>{label}</div>
      <div style={{ fontSize: 28, fontWeight: 700, fontVariantNumeric: "tabular-nums", marginTop: "var(--s-2)" }}>
        {value}
      </div>
    </div>
  );
}

export function AnalyticsPage({ api }: AnalyticsPageProps) {
  const [preset, setPreset] = useState<Preset>(30);
  const range = useMemo(() => rangeForPreset(preset), [preset]);
  const q = useAnalytics(api, range);
  const pastQ = usePastBookings(api);

  const segmented = (
    <div className="segmented" role="group" aria-label="Date range">
      {PRESETS.map((d) => (
        <button key={d} type="button" aria-pressed={preset === d} onClick={() => setPreset(d)}>
          {d} days
        </button>
      ))}
    </div>
  );

  return (
    <div className="page-pad">
      <PageHeader
        title="Analytics"
        lede="Booking volume and outcomes across your event types."
        actions={segmented}
      />

      {q.isLoading && <Spinner />}
      {q.isError && <p className="error">Could not load your analytics.</p>}

      {q.data && <AnalyticsBody data={q.data} />}

      {/* Mark-outcome list — always shown so hosts can record outcomes even before
          any analytics exist. PastBookings renders its own empty state. */}
      <div className="stack-4" style={{ marginTop: "var(--s-6)" }}>
        <div className="section-head"><h2>Mark outcomes</h2></div>
        <PastBookings bookings={pastQ.data ?? []} timezone={defaultTimezone()} />
      </div>
    </div>
  );
}

function AnalyticsBody({ data }: { data: Analytics }) {
  const { totals, byDay, byEventType, byHost } = data;

  if (totals.created === 0) {
    return (
      <div className="empty">
        <span className="empty-icon"><TrendIcon size={24} /></span>
        <h3>No bookings yet</h3>
        <p>Once invitees start booking, you'll see volume over time, top event types, and outcomes here.</p>
      </div>
    );
  }

  return (
    <div className="stack-4">
      <div className="row" style={{ gap: "var(--s-4)", flexWrap: "wrap", alignItems: "stretch" }}>
        <StatCard label="Total bookings" value={String(totals.created)} />
        <StatCard label="Confirmed" value={String(totals.confirmed)} />
        <StatCard label="Cancelled" value={String(totals.cancelled)} />
        <StatCard label="No-show rate" value={pct(data.noShowRate)} />
        <StatCard label="Poll conversion" value={pct(data.pollConversion)} />
        <StatCard label="View conversion" value={pct(data.viewConversion)} />
      </div>

      <div className="row" style={{ gap: "var(--s-4)", flexWrap: "wrap", alignItems: "stretch" }}>
        <BarList
          title="By day"
          emptyLabel="No bookings in this range."
          rows={byDay.map((d) => ({ label: shortDay(d.day), count: d.count }))}
        />
        <BarList
          title="By event type"
          emptyLabel="No bookings in this range."
          rows={byEventType.map((e) => ({ label: e.title, count: e.count }))}
        />
        <BarList
          title="By host"
          emptyLabel="No hosts in this range."
          rows={byHost.map((h) => ({ label: h.name, count: h.count }))}
        />
      </div>
    </div>
  );
}
