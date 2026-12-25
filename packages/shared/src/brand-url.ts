/** Accept only http(s) absolute URLs for operator-supplied brand links.
 *  Empty / whitespace → empty string. Non-http(s) schemes (`javascript:`,
 *  `data:`, …) and unparseable values are rejected. */

export function isHttpUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/** Normalize an optional brand URL: empty stays empty; http(s) is returned
 *  trimmed; anything else returns `null` so callers can reject or ignore. */
export function normalizeHttpUrl(value: string | undefined | null): string | null {
  const trimmed = (value ?? "").trim();
  if (!trimmed) return "";
  return isHttpUrl(trimmed) ? trimmed : null;
}
