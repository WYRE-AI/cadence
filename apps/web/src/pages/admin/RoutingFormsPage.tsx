import type { AdminApiClient } from "../../api/admin.js";
import { useRoutingForms } from "../../api/adminQueries.js";
import { Spinner } from "../../components/Spinner.js";
import { PageHeader } from "../../components/AppShell.js";
import { RouteIcon, PlusIcon } from "../../components/icons.js";

export interface RoutingFormsPageProps {
  api: AdminApiClient;
  onNew: () => void;
  onOpen: (id: string) => void;
}

export function RoutingFormsPage({ api, onNew, onOpen }: RoutingFormsPageProps) {
  const q = useRoutingForms(api);

  return (
    <div className="page-pad">
      <PageHeader
        title="Routing forms"
        lede="Ask a visitor a few questions, then route them to the right event type."
        actions={
          <button className="btn-primary" onClick={onNew}>
            <PlusIcon size={16} /> New form
          </button>
        }
      />

      {q.isLoading && <Spinner />}
      {q.isError && <p className="error">Could not load your routing forms.</p>}

      {q.data?.length === 0 && (
        <div className="empty">
          <span className="empty-icon"><RouteIcon size={24} /></span>
          <h3>No routing forms yet</h3>
          <p>Ask a visitor a few questions, then route them to the right event type.</p>
          <button className="btn-primary" onClick={onNew}>
            <PlusIcon size={16} /> Create form
          </button>
        </div>
      )}

      {q.data && q.data.length > 0 && (
        <div className="list">
          {q.data.map((f) => (
            <div
              key={f.id}
              className="list-row clickable"
              role="button"
              tabIndex={0}
              onClick={() => onOpen(f.id)}
              onKeyDown={(e) => { if (e.key === "Enter") onOpen(f.id); }}
            >
              <div className="grow">
                <div className="row-title">{f.title}</div>
                <div className="row" style={{ gap: "var(--s-2)", marginTop: "var(--s-2)", flexWrap: "wrap" }}>
                  <span className="chip">/{f.slug}</span>
                  <span className="chip">{f.questions.length} question{f.questions.length === 1 ? "" : "s"}</span>
                  <span className="chip">{f.rules.length} rule{f.rules.length === 1 ? "" : "s"}</span>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
