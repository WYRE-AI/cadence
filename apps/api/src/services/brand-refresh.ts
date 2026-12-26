/** Upper bound for a branding DB read so a hung refresh cannot stall callers. */
export const BRAND_REFRESH_TIMEOUT_MS = 1_500;

/** JS fallback sits slightly past the DB statement timeout so Postgres cancels first. */
export const BRAND_REFRESH_FALLBACK_SLACK_MS = 250;

type RefreshFn = () => Promise<void>;

/** One in-flight refresh per callback so concurrent callers share a single DB read. */
const inflight = new WeakMap<RefreshFn, Promise<void>>();

function safeTimeoutMs(timeoutMs: number): number {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return BRAND_REFRESH_TIMEOUT_MS;
  return Math.min(60_000, Math.max(1, Math.floor(timeoutMs)));
}

async function runBounded(refreshBrand: RefreshFn, label: string, timeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = refreshBrand();
  // The race loser may still reject after we return; keep that rejection handled.
  void refresh.catch(() => {});
  try {
    await Promise.race([
      refresh,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("branding refresh timed out")),
          timeoutMs + BRAND_REFRESH_FALLBACK_SLACK_MS,
        );
      }),
    ]);
  } catch (err) {
    console.error(`${label} branding refresh failed`, err);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Run a branding refresh with isolated errors and a timeout. Concurrent callers
 * that share the same refresh function await one in-flight read. A rejected or
 * pending read must not block booking acknowledgements or worker state checks.
 */
export async function refreshBrandBounded(
  refreshBrand: RefreshFn | undefined,
  label: string,
  timeoutMs = BRAND_REFRESH_TIMEOUT_MS,
): Promise<void> {
  if (!refreshBrand) return;
  const existing = inflight.get(refreshBrand);
  if (existing) {
    await existing;
    return;
  }
  const flight = runBounded(refreshBrand, label, safeTimeoutMs(timeoutMs)).finally(() => {
    inflight.delete(refreshBrand);
  });
  inflight.set(refreshBrand, flight);
  await flight;
}
