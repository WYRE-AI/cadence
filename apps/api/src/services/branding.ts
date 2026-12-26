import { eq, sql } from "drizzle-orm";
import * as schema from "@cadence/db";
import {
  brandingOverridesInput,
  type BrandingOverridesInput,
  type ResolvedBranding,
} from "@cadence/shared";
import { configureEmailBrand } from "@cadence/emails";
import type { Db } from "../db.js";
import { BRAND_REFRESH_TIMEOUT_MS, refreshBrandBounded } from "./brand-refresh.js";

export interface BrandingEnvDefaults {
  brandName: string;
  tagline: string;
  logoUrl: string;
  websiteUrl: string;
  supportEmail: string;
  primaryColor: string;
  accentColor: string;
  footerText: string;
}

const DEFAULT_PRIMARY = "#EDE947";
const DEFAULT_ACCENT = "#00C9DB";
const MAX_STATEMENT_TIMEOUT_MS = 60_000;

/** Positive integer milliseconds, capped so a bad caller cannot disable the bound. */
export function safeStatementTimeoutMs(timeoutMs: number): number {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error("branding statement timeout must be a positive integer");
  }
  return Math.min(MAX_STATEMENT_TIMEOUT_MS, Math.max(1, Math.floor(timeoutMs)));
}

export function brandingDefaultsFromEnv(env: {
  BRAND_NAME?: string;
  BRAND_TAGLINE?: string;
  BRAND_LOGO_URL?: string;
  BRAND_WEBSITE_URL?: string;
  BRAND_SUPPORT_EMAIL?: string;
  BRAND_PRIMARY_COLOR?: string;
  BRAND_ACCENT_COLOR?: string;
  BRAND_FOOTER_TEXT?: string;
  EMAIL_FROM?: string;
}): BrandingEnvDefaults {
  const name = env.BRAND_NAME?.trim() || "Cadence";
  return {
    brandName: name,
    tagline: env.BRAND_TAGLINE?.trim() || "",
    logoUrl: env.BRAND_LOGO_URL?.trim() || "",
    websiteUrl: env.BRAND_WEBSITE_URL?.trim() || "",
    supportEmail: env.BRAND_SUPPORT_EMAIL?.trim() || env.EMAIL_FROM?.trim() || "cadence@example.com",
    primaryColor: env.BRAND_PRIMARY_COLOR?.trim() || DEFAULT_PRIMARY,
    accentColor: env.BRAND_ACCENT_COLOR?.trim() || DEFAULT_ACCENT,
    footerText: env.BRAND_FOOTER_TEXT?.trim() || "",
  };
}

type BrandingRow = typeof schema.brandingSettings.$inferSelect;

function merge(defaults: BrandingEnvDefaults, row: BrandingRow | null | undefined): ResolvedBranding {
  const pick = <K extends keyof BrandingEnvDefaults>(
    key: K,
    dbVal: string | null | undefined,
  ): BrandingEnvDefaults[K] => (dbVal !== null && dbVal !== undefined && dbVal !== "" ? (dbVal as BrandingEnvDefaults[K]) : defaults[key]);

  const hasOverrides = !!(
    row &&
    (row.brandName ||
      row.tagline ||
      row.logoUrl ||
      row.websiteUrl ||
      row.supportEmail ||
      row.primaryColor ||
      row.accentColor ||
      row.footerText)
  );

  return {
    brandName: pick("brandName", row?.brandName),
    tagline: pick("tagline", row?.tagline),
    logoUrl: pick("logoUrl", row?.logoUrl),
    websiteUrl: pick("websiteUrl", row?.websiteUrl),
    supportEmail: pick("supportEmail", row?.supportEmail),
    primaryColor: pick("primaryColor", row?.primaryColor),
    accentColor: pick("accentColor", row?.accentColor),
    footerText: pick("footerText", row?.footerText),
    hasOverrides,
  };
}

/** In-memory branding cache with invalidation on write/reset. */
export class BrandingService {
  private cache: { value: ResolvedBranding; at: number; gen: number } | null = null;
  private generation = 0;
  private readonly ttlMs: number;

  constructor(
    private readonly db: Db,
    private readonly defaults: BrandingEnvDefaults,
    opts?: { ttlMs?: number },
  ) {
    this.ttlMs = opts?.ttlMs ?? 5_000;
  }

  invalidate(): void {
    this.cache = null;
    this.generation += 1;
  }

  async getResolved(opts?: { timeoutMs?: number }): Promise<ResolvedBranding> {
    for (;;) {
      const gen = this.generation;
      const now = Date.now();
      if (this.cache && this.cache.gen === gen && now - this.cache.at < this.ttlMs) {
        return this.cache.value;
      }
      const row = await this.readSettings(opts?.timeoutMs);
      if (this.generation !== gen) continue;
      const value = merge(this.defaults, row);
      this.cache = { value, at: now, gen };
      return value;
    }
  }

  /**
   * Read the singleton branding row. When `timeoutMs` is set, the statement
   * runs under a transaction-local `statement_timeout` so a blocked read is
   * cancelled by Postgres and its pooled connection is released. Other queries
   * keep the pool default.
   */
  private async readSettings(timeoutMs?: number) {
    if (timeoutMs == null) {
      return this.db.query.brandingSettings.findFirst({
        where: eq(schema.brandingSettings.id, 1),
      });
    }
    const ms = safeStatementTimeoutMs(timeoutMs);
    return this.db.transaction(async (tx) => {
      // Transaction-local: Postgres cancels this read and returns the
      // connection to the pool. Other queries keep the session default.
      await tx.execute(sql`select set_config('statement_timeout', ${String(ms)}, true)`);
      return tx.query.brandingSettings.findFirst({
        where: eq(schema.brandingSettings.id, 1),
      });
    });
  }

  /** Apply env defaults to the email renderer without reading the database. */
  applyEnvBrand(): void {
    configureEmailBrand({
      name: this.defaults.brandName,
      logoUrl: this.defaults.logoUrl,
      websiteUrl: this.defaults.websiteUrl,
      footerLabel: this.defaults.footerText || this.defaults.brandName,
      primaryColor: this.defaults.primaryColor,
      accentColor: this.defaults.accentColor,
    });
  }

  /** Load DB branding and apply it to the process-local email renderer. */
  async syncEmailBrand(opts?: { timeoutMs?: number }): Promise<ResolvedBranding> {
    // Bypass TTL so other replicas (and this process after another replica's
    // save) pick up persisted branding before sending mail.
    this.invalidate();
    const resolved = await this.getResolved(opts);
    configureEmailBrand({
      name: resolved.brandName,
      logoUrl: resolved.logoUrl,
      websiteUrl: resolved.websiteUrl,
      footerLabel: resolved.footerText || resolved.brandName,
      primaryColor: resolved.primaryColor,
      accentColor: resolved.accentColor,
    });
    return resolved;
  }

  async updateOverrides(
    input: BrandingOverridesInput,
    updatedBy: string | null,
  ): Promise<ResolvedBranding> {
    const parsed = brandingOverridesInput.parse(input);
    await this.db
      .insert(schema.brandingSettings)
      .values({
        id: 1,
        brandName: parsed.brandName ?? null,
        tagline: parsed.tagline ?? null,
        logoUrl: parsed.logoUrl ?? null,
        websiteUrl: parsed.websiteUrl ?? null,
        supportEmail: parsed.supportEmail ?? null,
        primaryColor: parsed.primaryColor ?? null,
        accentColor: parsed.accentColor ?? null,
        footerText: parsed.footerText ?? null,
        updatedAt: new Date(),
        updatedBy,
      })
      .onConflictDoUpdate({
        target: schema.brandingSettings.id,
        set: {
          brandName: parsed.brandName ?? null,
          tagline: parsed.tagline ?? null,
          logoUrl: parsed.logoUrl ?? null,
          websiteUrl: parsed.websiteUrl ?? null,
          supportEmail: parsed.supportEmail ?? null,
          primaryColor: parsed.primaryColor ?? null,
          accentColor: parsed.accentColor ?? null,
          footerText: parsed.footerText ?? null,
          updatedAt: new Date(),
          updatedBy,
        },
      });
    this.invalidate();
    return this.getResolved();
  }

  /** Clear all DB overrides so env defaults apply again. */
  async resetOverrides(updatedBy: string | null): Promise<ResolvedBranding> {
    await this.db
      .insert(schema.brandingSettings)
      .values({
        id: 1,
        brandName: null,
        tagline: null,
        logoUrl: null,
        websiteUrl: null,
        supportEmail: null,
        primaryColor: null,
        accentColor: null,
        footerText: null,
        updatedAt: new Date(),
        updatedBy,
      })
      .onConflictDoUpdate({
        target: schema.brandingSettings.id,
        set: {
          brandName: null,
          tagline: null,
          logoUrl: null,
          websiteUrl: null,
          supportEmail: null,
          primaryColor: null,
          accentColor: null,
          footerText: null,
          updatedAt: new Date(),
          updatedBy,
        },
      });
    this.invalidate();
    return this.getResolved();
  }
}

/**
 * Startup brand load. Env defaults are applied first so a failed or timed-out
 * DB read cannot block listen or leave the renderer unconfigured. The DB read
 * itself uses a statement timeout and a JS fallback.
 */
export async function syncBrandAtStartup(branding: BrandingService): Promise<void> {
  branding.applyEnvBrand();
  await refreshBrandBounded(async () => {
    await branding.syncEmailBrand({ timeoutMs: BRAND_REFRESH_TIMEOUT_MS });
  }, "[startup]");
}
