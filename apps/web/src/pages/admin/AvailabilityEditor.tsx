import { useEffect, useState } from "react";
import type { DailyWindow, DateOverride } from "@cadence/shared";
import type { AdminApiClient } from "../../api/admin.js";
import { useAdminAvailability, useSaveAvailability } from "../../api/adminQueries.js";
import { WeeklyHours } from "../../components/WeeklyHours.js";
import { DateOverrides } from "../../components/DateOverrides.js";
import { Spinner } from "../../components/Spinner.js";
import { PageHeader } from "../../components/AppShell.js";
import { CheckIcon } from "../../components/icons.js";
import { defaultTimezone } from "../../lib/time.js";

export interface AvailabilityEditorProps { api: AdminApiClient; }

export function AvailabilityEditor({ api }: AvailabilityEditorProps) {
  const q = useAdminAvailability(api);
  const save = useSaveAvailability(api);
  const [timezone, setTimezone] = useState<string>(defaultTimezone());
  const [weekly, setWeekly] = useState<DailyWindow[]>([]);
  const [overrides, setOverrides] = useState<DateOverride[]>([]);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (q.data) {
      setTimezone(q.data.timezone);
      setWeekly(q.data.weekly);
      setOverrides(q.data.overrides);
    }
  }, [q.data]);

  if (q.isLoading) return <Spinner />;

  return (
    <div className="page-pad">
      <PageHeader
        title="Availability"
        lede="Your weekly hours and day-off overrides."
        actions={
          <div className="row" style={{ gap: "var(--s-3)" }}>
            {saved && (
              <span className="notice-success row" style={{ gap: "var(--s-1)" }}>
                <CheckIcon size={15} /> Saved.
              </span>
            )}
            <button
              className="btn-primary"
              disabled={save.isPending}
              onClick={() =>
                save.mutate({ timezone, weekly, overrides }, { onSuccess: () => setSaved(true) })
              }
            >
              Save availability
            </button>
          </div>
        }
      />

      <div className="card" style={{ marginBottom: "var(--s-4)", maxWidth: 360 }}>
        <div className="field" style={{ marginBottom: 0 }}>
          <label htmlFor="tz">Timezone</label>
          <input id="tz" value={timezone} onChange={(e) => setTimezone(e.target.value)} />
        </div>
      </div>

      <div className="section-head">
        <h2>Weekly hours</h2>
      </div>
      <div className="card" style={{ marginBottom: "var(--s-4)" }}>
        <WeeklyHours value={weekly} onChange={setWeekly} />
      </div>

      <div className="section-head">
        <h2>Days off</h2>
      </div>
      <div className="card">
        <DateOverrides value={overrides} onChange={setOverrides} />
      </div>
    </div>
  );
}
