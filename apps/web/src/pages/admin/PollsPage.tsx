import { ChartIcon, PlusIcon } from "../../components/icons.js";
import type { AdminApiClient } from "../../api/admin.js";
import { usePolls } from "../../api/adminQueries.js";
import { Spinner } from "../../components/Spinner.js";
import { PageHeader } from "../../components/AppShell.js";

export interface PollsPageProps {
  api: AdminApiClient;
  onNew: () => void;
  onOpen: (id: string) => void;
}

function statusClass(status: string): string {
  if (status === "open") return "badge is-open";
  if (status === "finalized") return "badge is-cyan";
  return "badge is-neutral";
}

export function PollsPage({ api, onNew, onOpen }: PollsPageProps) {
  const q = usePolls(api);

  return (
    <div className="page-pad">
      <PageHeader
        title="Polls"
        lede="Propose a few times, share the voting link, then book the winning slot."
        actions={
          <button className="btn-primary" onClick={onNew}>
            <PlusIcon size={16} /> New poll
          </button>
        }
      />

      {q.isLoading && <Spinner />}
      {q.isError && <p className="error">Could not load your polls.</p>}

      {q.data?.length === 0 && (
        <div className="empty">
          <span className="empty-icon"><ChartIcon size={24} /></span>
          <h3>No polls yet</h3>
          <p>Create a poll, share the voting link, then book the winning slot.</p>
          <button className="btn-primary" onClick={onNew}>
            <PlusIcon size={16} /> Create poll
          </button>
        </div>
      )}

      {q.data && q.data.length > 0 && (
        <div className="list">
          {q.data.map((p) => (
            <div key={p.id} className="list-row clickable" role="button" tabIndex={0}
              onClick={() => onOpen(p.id)}
              onKeyDown={(e) => { if (e.key === "Enter") onOpen(p.id); }}>
              <div className="grow">
                <div className="row-title">{p.title}</div>
                <div className="row" style={{ gap: "var(--s-2)", marginTop: "var(--s-2)", flexWrap: "wrap" }}>
                  <span className="chip">{p.optionCount} option{p.optionCount === 1 ? "" : "s"}</span>
                  <span className="chip">{p.voterCount} voter{p.voterCount === 1 ? "" : "s"}</span>
                </div>
              </div>
              <span className={statusClass(p.status)}>{p.status}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
