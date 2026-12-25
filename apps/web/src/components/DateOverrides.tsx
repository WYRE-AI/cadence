import type { DateOverride } from "@cadence/shared";
import { PlusIcon, TrashIcon } from "./icons.js";

export interface DateOverridesProps {
  value: DateOverride[];
  onChange: (next: DateOverride[]) => void;
}

const DATE_INPUT_STYLE: React.CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontVariantNumeric: "tabular-nums",
  fontSize: 14,
  padding: "7px 10px",
  border: "1px solid var(--border)",
  borderRadius: "var(--r-md)",
  color: "var(--fg)",
  background: "var(--surface)",
};

export function DateOverrides({ value, onChange }: DateOverridesProps) {
  function setDate(index: number, date: string) {
    onChange(value.map((o, i) => (i === index ? { ...o, date } : o)));
  }
  function add() { onChange([...value, { date: "", windows: [] }]); }
  function remove(index: number) { onChange(value.filter((_, i) => i !== index)); }

  return (
    <div className="stack-4">
      {value.length > 0 && (
        <div className="list">
          {value.map((o, i) => (
            <div key={i} className="list-row">
              <input
                aria-label={`override date ${i + 1}`}
                type="date"
                value={o.date}
                style={DATE_INPUT_STYLE}
                onChange={(e) => setDate(i, e.target.value)}
              />
              <span className="grow">
                <span className="badge is-neutral">Unavailable (day off)</span>
              </span>
              <button type="button" className="btn-ghost-danger row" style={{ gap: "var(--s-1)" }} onClick={() => remove(i)}>
                <TrashIcon size={14} /> Remove
              </button>
            </div>
          ))}
        </div>
      )}
      <button type="button" className="btn-secondary row" style={{ gap: "var(--s-1)" }} onClick={add}>
        <PlusIcon size={15} /> Add day off
      </button>
    </div>
  );
}
