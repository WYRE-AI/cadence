import { Column, Param } from "drizzle-orm";

function walk(node: unknown, cols: string[], params: unknown[], sqlText: string[]): void {
  if (node == null) return;
  if (typeof node === "string" || typeof node === "number" || typeof node === "boolean") {
    // drizzle `sql` templates inline interpolations as raw primitives
    params.push(node);
    if (typeof node === "string") sqlText.push(node);
    return;
  }
  if (node instanceof Column) {
    cols.push(node.name);
    return;
  }
  if (node instanceof Param) {
    params.push(node.value);
    return;
  }
  if (Array.isArray(node)) {
    for (const c of node) walk(c, cols, params, sqlText);
    return;
  }
  if (typeof node === "object") {
    const rec = node as { queryChunks?: unknown[]; value?: unknown; constructor?: { name?: string } };
    if (Array.isArray(rec.queryChunks)) {
      for (const c of rec.queryChunks) walk(c, cols, params, sqlText);
      return;
    }
    // StringChunk.value is string[] of SQL fragments, not bound parameters.
    if (Array.isArray(rec.value)) {
      for (const s of rec.value) {
        if (typeof s === "string") sqlText.push(s);
      }
    } else if (typeof rec.value === "string") {
      sqlText.push(rec.value);
    }
  }
}

export function inspectWhere(where: unknown): { cols: string[]; params: unknown[]; sql: string } {
  const cols: string[] = [];
  const params: unknown[] = [];
  const sqlText: string[] = [];
  walk(where, cols, params, sqlText);
  return { cols, params, sql: sqlText.join(" ") };
}

export function findFakeUsers<T extends { id: string; email: string }>(
  users: T[],
  fields: Record<string, keyof T>,
  where: unknown,
): T[] {
  const { cols, params, sql } = inspectWhere(where);
  if (sql.toLowerCase().includes("lower")) {
    const email = String(params[params.length - 1] ?? "").toLowerCase();
    return users.filter((u) => u.email.toLowerCase() === email);
  }
  const col = cols.find((c) => fields[c]);
  const key = col ? fields[col] : undefined;
  if (!key) throw new Error(`fake db: unsupported where (column: ${col ?? "?"})`);
  const value = params[0];
  return users.filter((u) => u[key] === value);
}

const SUBJECT_COLS = ["entra_oid", "google_sub", "cloudflare_sub"] as const;

export function findFakeUserForUpdate<T extends { id: string }>(
  users: T[],
  fields: Record<string, keyof T>,
  where: unknown,
): T | undefined {
  const { cols, params } = inspectWhere(where);
  let row: T | undefined;
  if (cols.includes("id")) {
    const id = params.find((p) => users.some((u) => u.id === p));
    if (typeof id === "string") row = users.find((u) => u.id === id);
  } else {
    const col = cols.find((c) => fields[c]);
    const key = col ? fields[col] : undefined;
    if (!key) throw new Error(`fake db: unsupported update where (column: ${col ?? "?"})`);
    row = users.find((u) => u[key] === params[0]);
  }
  if (!row) return undefined;
  // Conditional provider-link writes: id AND (subject IS NULL OR subject = identity).
  for (const col of SUBJECT_COLS) {
    if (!cols.includes(col)) continue;
    const key = fields[col];
    if (!key) continue;
    const current = row[key];
    if (current == null) continue;
    if (!params.includes(current)) return undefined;
  }
  return row;
}
