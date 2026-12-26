import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { configureEmailBrand, getEmailBrand, resetEmailBrand } from "@cadence/emails";
import { startTestDb, type TestDb } from "./helpers/pg.js";
import { makeDb, type Db } from "../src/db.js";
import { BrandingService, brandingDefaultsFromEnv, syncBrandAtStartup } from "../src/services/branding.js";
import {
  refreshBrandBounded,
  BRAND_REFRESH_FALLBACK_SLACK_MS,
} from "../src/services/brand-refresh.js";

function errorText(err: unknown): string {
  if (err instanceof Error) {
    const code = "code" in err ? String((err as { code?: unknown }).code ?? "") : "";
    const cause = "cause" in err ? errorText((err as { cause?: unknown }).cause) : "";
    return `${err.message} ${code} ${cause}`;
  }
  return typeof err === "string" ? err : "";
}

/** Postgres cancels the branding read with SQLSTATE 57014 / statement timeout. */
function isStatementTimeout(err: unknown): boolean {
  return /57014|canceling statement due to statement timeout|query_canceled/i.test(errorText(err));
}

let tdb: TestDb;
let db: Db;

beforeAll(async () => {
  tdb = await startTestDb();
  db = makeDb(tdb.url).db;
}, 120_000);

afterAll(async () => {
  await tdb?.stop();
});

describe("refreshBrandBounded", () => {
  it("coalesces concurrent callers onto one in-flight refresh", async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const refresh = async () => {
      calls += 1;
      await gate;
    };
    const first = refreshBrandBounded(refresh, "coalesce-a", 1_000);
    const second = refreshBrandBounded(refresh, "coalesce-b", 1_000);
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toBe(1);
    release();
    await Promise.all([first, second]);
    expect(calls).toBe(1);
  });

  it("cancels a blocked branding read in Postgres and leaves the pool usable", async () => {
    const svc = new BrandingService(
      db,
      brandingDefaultsFromEnv({ BRAND_NAME: "Cadence" }),
    );
    // Timeout setup must succeed on an unlocked read before we prove cancellation.
    await expect(svc.syncEmailBrand({ timeoutMs: 300 })).resolves.toMatchObject({
      brandName: "Cadence",
    });
    const errors: unknown[] = [];
    await tdb.sql.begin(async (lock) => {
      await lock`LOCK TABLE branding_settings IN ACCESS EXCLUSIVE MODE`;
      const started = Date.now();
      // Distinct callbacks so single-flight cannot hide a leaked connection.
      await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          refreshBrandBounded(
            async () => {
              try {
                await svc.syncEmailBrand({ timeoutMs: 300 });
              } catch (err) {
                errors.push(err);
                throw err;
              }
            },
            `pool-${i}`,
            300,
          ),
        ),
      );
      expect(Date.now() - started).toBeLessThan(300 + BRAND_REFRESH_FALLBACK_SLACK_MS + 1_500);
      expect(errors).toHaveLength(10);
      for (const err of errors) {
        expect(isStatementTimeout(err)).toBe(true);
      }
      const queryStarted = Date.now();
      await db.query.users.findFirst();
      expect(Date.now() - queryStarted).toBeLessThan(1_500);
    });
  });

  it("handles refresh failures and fallback timeouts without unhandled rejections", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      await refreshBrandBounded(async () => {
        throw new Error("branding db down");
      }, "reject");
      await refreshBrandBounded(() => new Promise<void>(() => {}), "hang", 40);
      await new Promise((r) => setTimeout(r, 30));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("startup falls back to env branding when the DB read is blocked", async () => {
    resetEmailBrand();
    configureEmailBrand({ name: "StaleBrand" });
    const svc = new BrandingService(
      db,
      brandingDefaultsFromEnv({ BRAND_NAME: "StartupCadence" }),
    );
    await tdb.sql.begin(async (lock) => {
      await lock`LOCK TABLE branding_settings IN ACCESS EXCLUSIVE MODE`;
      const started = Date.now();
      await syncBrandAtStartup(svc);
      expect(Date.now() - started).toBeLessThan(4_000);
      expect(getEmailBrand().name).toBe("StartupCadence");
    });
  });
});
