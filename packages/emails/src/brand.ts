import { normalizeHttpUrl } from "@cadence/shared";

/** White-label brand settings for transactional emails.
 *  Call `configureEmailBrand` from the API process at startup so env-driven
 *  values apply. Defaults are generic Cadence — no third-party logo host.
 *  Logo/website URLs must be http(s); other schemes are ignored (empty). */

export interface EmailBrand {
  name: string;
  logoUrl: string;
  websiteUrl: string;
  footerLabel: string;
}

const defaults: EmailBrand = {
  name: "Cadence",
  logoUrl: "",
  websiteUrl: "",
  footerLabel: "Cadence",
};

let current: EmailBrand = { ...defaults };

function safeUrl(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  return normalizeHttpUrl(value) ?? "";
}

export function configureEmailBrand(partial: Partial<EmailBrand>): void {
  const next = { ...current, ...partial };
  if (partial.logoUrl !== undefined) next.logoUrl = safeUrl(partial.logoUrl) ?? "";
  if (partial.websiteUrl !== undefined) next.websiteUrl = safeUrl(partial.websiteUrl) ?? "";
  current = next;
}

export function getEmailBrand(): EmailBrand {
  return current;
}

/** Reset to defaults — used by tests. */
export function resetEmailBrand(): void {
  current = { ...defaults };
}
