import { eq } from "drizzle-orm";
import * as schema from "@cadence/db";
import {
  brandingOverridesInput,
  type BrandingOverridesInput,
  type ResolvedBranding,
} from "@cadence/shared";
import type { Db } from "../db.js";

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
  private cache: { value: ResolvedBranding; at: number } | null = null;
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
  }

  async getResolved(): Promise<ResolvedBranding> {
    const now = Date.now();
    if (this.cache && now - this.cache.at < this.ttlMs) return this.cache.value;
    const row = await this.db.query.brandingSettings.findFirst({
      where: eq(schema.brandingSettings.id, 1),
    });
    const value = merge(this.defaults, row);
    this.cache = { value, at: now };
    return value;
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
