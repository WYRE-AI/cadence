import { DateTime } from "luxon";
import type {
  ComputeSlotsInput,
  HostAvailability,
  Slot,
} from "@cadence/shared";
import { expandFreeWindows } from "./working-hours.js";
import { intersect, type Interval } from "./intervals.js";
import { sliceSlots, type RawSlot } from "./slots.js";
import { pickRoundRobinHost } from "./fairness.js";

/** Apply buffers by widening each busy block before window expansion. */
function bufferedHost(h: HostAvailability, before: number, after: number): HostAvailability {
  if (before === 0 && after === 0) return h;
  return {
    ...h,
    busy: h.busy.map((b) => ({
      start: DateTime.fromISO(b.start, { zone: "utc" })
        .minus({ minutes: before })
        .toUTC()
        .toISO()!,
      end: DateTime.fromISO(b.end, { zone: "utc" })
        .plus({ minutes: after })
        .toUTC()
        .toISO()!,
    })),
  };
}

function freeWindowsFor(input: ComputeSlotsInput, h: HostAvailability): Interval[] {
  const buffered = bufferedHost(h, input.bufferBefore, input.bufferAfter);
  return expandFreeWindows(buffered, input.rangeStart, input.rangeEnd);
}

function minStartOf(input: ComputeSlotsInput): DateTime {
  return DateTime.fromISO(input.now, { zone: "utc" }).plus({
    minutes: input.minNotice,
  });
}

function toSlot(raw: RawSlot, hostIds: string[], remaining?: number): Slot {
  return {
    start: raw.start.toUTC().toISO()!,
    end: raw.end.toUTC().toISO()!,
    hostIds,
    ...(remaining === undefined ? {} : { remaining }),
  };
}

export function computeSlots(input: ComputeSlotsInput): Slot[] {
  const minStart = minStartOf(input);
  const slice = (windows: Interval[]): RawSlot[] =>
    sliceSlots(windows, {
      duration: input.duration,
      granularity: input.granularity,
      minStart,
    });

  switch (input.policy) {
    case "ONE_ON_ONE": {
      const h = input.hosts[0]!;
      return slice(freeWindowsFor(input, h)).map((r) => toSlot(r, [h.hostId]));
    }
    case "COLLECTIVE":
      return computeCollective(input, slice);
    case "ROUND_ROBIN":
      return computeRoundRobin(input, slice);
    case "GROUP":
      return computeGroup(input, slice);
  }
}

function computeCollective(
  input: ComputeSlotsInput,
  slice: (w: Interval[]) => RawSlot[],
): Slot[] {
  const perHost = input.hosts.map((h) => freeWindowsFor(input, h));
  let overlap = perHost[0] ?? [];
  for (let i = 1; i < perHost.length; i++) {
    overlap = intersect(overlap, perHost[i]!);
  }
  const hostIds = input.hosts.map((h) => h.hostId);
  return slice(overlap).map((r) => toSlot(r, hostIds));
}
function computeRoundRobin(
  input: ComputeSlotsInput,
  slice: (w: Interval[]) => RawSlot[],
): Slot[] {
  // Slice each host once, then reuse the result for both maps.
  const freeByHost = new Map<string, Set<string>>();
  const allStarts = new Map<string, RawSlot>();
  for (const h of input.hosts) {
    const slots = slice(freeWindowsFor(input, h));
    const starts = new Set<string>();
    for (const r of slots) {
      const iso = r.start.toUTC().toISO()!;
      starts.add(iso);
      allStarts.set(iso, r);
    }
    freeByHost.set(h.hostId, starts);
  }
  const counts: Record<string, number> = { ...(input.assignmentCounts ?? {}) };
  const out: Slot[] = [];
  for (const startIso of [...allStarts.keys()].sort()) {
    const candidates = input.hosts
      .map((h) => h.hostId)
      .filter((id) => freeByHost.get(id)!.has(startIso));
    if (candidates.length === 0) continue;
    const chosen = pickRoundRobinHost(candidates, counts);
    counts[chosen] = (counts[chosen] ?? 0) + 1;
    out.push(toSlot(allStarts.get(startIso)!, [chosen]));
  }
  return out;
}
function computeGroup(
  input: ComputeSlotsInput,
  slice: (w: Interval[]) => RawSlot[],
): Slot[] {
  const h = input.hosts[0]!;
  const capacity = input.capacity ?? 1;
  const booked = input.bookedCounts ?? {};
  const out: Slot[] = [];
  for (const r of slice(freeWindowsFor(input, h))) {
    const startIso = r.start.toUTC().toISO()!;
    const remaining = capacity - (booked[startIso] ?? 0);
    if (remaining <= 0) continue;
    out.push(toSlot(r, [h.hostId], remaining));
  }
  return out;
}
