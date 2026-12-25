import { DateTime } from "luxon";

export interface Interval {
  start: DateTime;
  end: DateTime;
}

const byStart = (a: Interval, b: Interval) =>
  a.start.toMillis() - b.start.toMillis();

/** Merge overlapping/adjacent intervals; returns sorted, non-overlapping set. */
export function merge(intervals: Interval[]): Interval[] {
  const sorted = [...intervals]
    .filter((i) => i.end > i.start)
    .sort(byStart);
  const out: Interval[] = [];
  for (const cur of sorted) {
    const last = out[out.length - 1];
    if (last && cur.start <= last.end) {
      if (cur.end > last.end) last.end = cur.end;
    } else {
      out.push({ start: cur.start, end: cur.end });
    }
  }
  return out;
}

/** base minus holes. */
export function subtract(base: Interval[], holes: Interval[]): Interval[] {
  const merged = merge(holes);
  let result = merge(base);
  for (const hole of merged) {
    const next: Interval[] = [];
    for (const seg of result) {
      // no overlap
      if (hole.end <= seg.start || hole.start >= seg.end) {
        next.push(seg);
        continue;
      }
      // left remainder
      if (hole.start > seg.start) next.push({ start: seg.start, end: hole.start });
      // right remainder
      if (hole.end < seg.end) next.push({ start: hole.end, end: seg.end });
    }
    result = next;
  }
  return result;
}

/** Time present in BOTH a and b. */
export function intersect(a: Interval[], b: Interval[]): Interval[] {
  const A = merge(a);
  const B = merge(b);
  const out: Interval[] = [];
  let i = 0;
  let j = 0;
  while (i < A.length && j < B.length) {
    const start = A[i]!.start > B[j]!.start ? A[i]!.start : B[j]!.start;
    const end = A[i]!.end < B[j]!.end ? A[i]!.end : B[j]!.end;
    if (end > start) out.push({ start, end });
    if (A[i]!.end < B[j]!.end) i++;
    else j++;
  }
  return out;
}
