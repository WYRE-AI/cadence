import { normalizeHttpUrl, BRAND_HEX_COLOR } from "@cadence/shared";

/** White-label brand settings for transactional emails.
 *  Call `configureEmailBrand` from the API process at startup (and after admin
 *  branding updates) so env + DB-driven values apply. Defaults are generic
 *  Cadence — no third-party logo host. Logo/website URLs must be http(s);
 *  other schemes are ignored (empty). */

export interface EmailBrand {
  name: string;
  logoUrl: string;
  websiteUrl: string;
  footerLabel: string;
  /** Optional #RRGGBB used for accent rules/links in HTML email. */
  accentColor: string;
  /** Optional #RRGGBB used for primary CTA background. */
  primaryColor: string;
}

const defaults: EmailBrand = {
  name: "Cadence",
  logoUrl: "",
  websiteUrl: "",
  footerLabel: "Cadence",
  accentColor: "#00C9DB",
  primaryColor: "#EDE947",
};

let current: EmailBrand = { ...defaults };

function safeUrl(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  return normalizeHttpUrl(value) ?? "";
}

function safeHex(value: string | undefined, fallback: string): string {
  if (value === undefined) return fallback;
  const trimmed = value.trim();
  return BRAND_HEX_COLOR.test(trimmed) ? trimmed : fallback;
}

export function configureEmailBrand(partial: Partial<EmailBrand>): void {
  const next = { ...current, ...partial };
  if (partial.logoUrl !== undefined) next.logoUrl = safeUrl(partial.logoUrl) ?? "";
  if (partial.websiteUrl !== undefined) next.websiteUrl = safeUrl(partial.websiteUrl) ?? "";
  if (partial.primaryColor !== undefined) {
    next.primaryColor = safeHex(partial.primaryColor, defaults.primaryColor);
  }
  if (partial.accentColor !== undefined) {
    next.accentColor = safeHex(partial.accentColor, defaults.accentColor);
  }
  current = next;
}

export function getEmailBrand(): EmailBrand {
  return current;
}

/** Reset to defaults — used by tests. */
export function resetEmailBrand(): void {
  current = { ...defaults };
}
