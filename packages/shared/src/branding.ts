import { z } from "zod";
import { normalizeHttpUrl } from "./brand-url.js";

/** Strict `#RRGGBB` — rejects CSS injection / shorthand / named colors. */
export const BRAND_HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

const brandHttpUrl = z
  .string()
  .nullable()
  .optional()
  .transform((v, ctx) => {
    if (v === null || v === undefined) return null;
    const normalized = normalizeHttpUrl(v);
    if (normalized === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "must be an http(s) URL (javascript:/data: and other schemes are rejected)",
      });
      return z.NEVER;
    }
    return normalized === "" ? null : normalized;
  });

const plainText = (max: number) =>
  z
    .string()
    .nullable()
    .optional()
    .transform((v) => {
      if (v === null || v === undefined) return null;
      const trimmed = v.trim();
      return trimmed === "" ? null : trimmed;
    })
    .refine((v) => v === null || v.length <= max, { message: `must be at most ${max} characters` });

const hexColor = z
  .string()
  .nullable()
  .optional()
  .transform((v) => {
    if (v === null || v === undefined) return null;
    const trimmed = v.trim();
    return trimmed === "" ? null : trimmed;
  })
  .refine((v) => v === null || BRAND_HEX_COLOR.test(v), {
    message: "must be a #RRGGBB hex color",
  });

const supportEmail = z
  .string()
  .nullable()
  .optional()
  .transform((v) => {
    if (v === null || v === undefined) return null;
    const trimmed = v.trim();
    return trimmed === "" ? null : trimmed;
  })
  .refine(
    (v) => v === null || (v.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)),
    { message: "must be a valid email address" },
  );

/** Writable branding overrides (null/empty clears that field back to env default). */
export const brandingOverridesInput = z.object({
  brandName: plainText(80),
  tagline: plainText(160),
  logoUrl: brandHttpUrl,
  websiteUrl: brandHttpUrl,
  supportEmail,
  primaryColor: hexColor,
  accentColor: hexColor,
  footerText: plainText(240),
});

export type BrandingOverridesInput = z.infer<typeof brandingOverridesInput>;

/** Resolved branding returned by GET /v1/branding (safe public fields). */
export const resolvedBranding = z.object({
  brandName: z.string(),
  tagline: z.string(),
  logoUrl: z.string(),
  websiteUrl: z.string(),
  supportEmail: z.string(),
  primaryColor: z.string(),
  accentColor: z.string(),
  footerText: z.string(),
  /** True when any DB override is set (admin UI "reset" affordance). */
  hasOverrides: z.boolean(),
});

export type ResolvedBranding = z.infer<typeof resolvedBranding>;

export type AuthProviderId = "entra" | "google" | "cloudflare";

export const authProvidersResponse = z.object({
  providers: z.array(z.enum(["entra", "google", "cloudflare"])),
  defaultProvider: z.enum(["entra", "google", "cloudflare"]).optional(),
});

export type AuthProvidersResponse = z.infer<typeof authProvidersResponse>;
