/** Upper bound for a branding DB read so a hung refresh cannot stall callers. */
export const BRAND_REFRESH_TIMEOUT_MS = 1_500;

/**
 * Run a branding refresh with isolated errors and a timeout. A rejected or
 * pending read must not block booking acknowledgements or worker state checks.
 */
export async function refreshBrandBounded(
  refreshBrand: (() => Promise<void>) | undefined,
  label: string,
  timeoutMs = BRAND_REFRESH_TIMEOUT_MS,
): Promise<void> {
  if (!refreshBrand) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      refreshBrand(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("branding refresh timed out")), timeoutMs);
      }),
    ]);
  } catch (err) {
    console.error(`${label} branding refresh failed`, err);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
