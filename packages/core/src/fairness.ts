/** Pick the host with the fewest current assignments; ties → lowest hostId. */
export function pickRoundRobinHost(
  candidateIds: string[],
  counts: Record<string, number>,
): string {
  return [...candidateIds].sort((a, b) => {
    const ca = counts[a] ?? 0;
    const cb = counts[b] ?? 0;
    if (ca !== cb) return ca - cb;
    return a < b ? -1 : 1;
  })[0]!;
}
