import { normalizeHttpUrl } from "@cadence/shared";

/** White-label brand settings for the SPA.
 *  Override via Vite env (`VITE_BRAND_*`). Empty logo URL falls back to an
 *  inline SVG wordmark so installs never depend on a third-party image host.
 *  Logo/website URLs must be http(s); other schemes are ignored (empty). */

export interface BrandConfig {
  name: string;
  logoUrl: string;
  websiteUrl: string;
  supportEmail: string;
}

/** Sanitize a Vite brand URL env: http(s) kept, empty kept, unsafe schemes → "". */
export function sanitizeBrandUrl(value: string | undefined): string {
  return normalizeHttpUrl(value) ?? "";
}

export const brand: BrandConfig = {
  name: import.meta.env.VITE_BRAND_NAME || "Cadence",
  logoUrl: sanitizeBrandUrl(import.meta.env.VITE_BRAND_LOGO_URL),
  websiteUrl: sanitizeBrandUrl(import.meta.env.VITE_BRAND_WEBSITE_URL),
  supportEmail: import.meta.env.VITE_BRAND_SUPPORT_EMAIL || "cadence@example.com",
};

/** Simple calendar mark used when no logo URL is configured. */
export function BrandMark({ size = 22, title }: { size?: number; title?: string }) {
  const label = title ?? brand.name;
  if (brand.logoUrl) {
    return <img src={brand.logoUrl} alt={label} width={size} height={size} />;
  }
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden={title ? undefined : true}
      role={title ? "img" : undefined}
    >
      {title ? <title>{title}</title> : null}
      <rect x="3" y="4" width="18" height="18" rx="3" fill="var(--cadence-cyan)" />
      <path d="M8 2v4M16 2v4M3 10h18" stroke="#fff" strokeWidth="1.75" strokeLinecap="round" />
      <circle cx="12" cy="15.5" r="2.25" fill="#fff" />
    </svg>
  );
}
