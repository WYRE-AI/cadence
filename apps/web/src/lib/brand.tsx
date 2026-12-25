import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { normalizeHttpUrl, BRAND_HEX_COLOR, type ResolvedBranding } from "@cadence/shared";

const DEFAULT_PRIMARY = "#EDE947";
const DEFAULT_ACCENT = "#00C9DB";

/** Sanitize a Vite brand URL env: http(s) kept, empty kept, unsafe schemes → "". */
export function sanitizeBrandUrl(value: string | undefined): string {
  return normalizeHttpUrl(value) ?? "";
}

/** Keep `#RRGGBB` colors; otherwise fall back so CSS/style injection is impossible. */
export function sanitizeBrandColor(value: string | undefined, fallback: string): string {
  const trimmed = (value ?? "").trim();
  return BRAND_HEX_COLOR.test(trimmed) ? trimmed : fallback;
}

/** Build-time Vite defaults — used until `/v1/branding` loads (and as fallback). */
export function viteBrandDefaults(): ResolvedBranding {
  return {
    brandName: import.meta.env.VITE_BRAND_NAME || "Cadence",
    tagline: import.meta.env.VITE_BRAND_TAGLINE || "",
    logoUrl: sanitizeBrandUrl(import.meta.env.VITE_BRAND_LOGO_URL),
    websiteUrl: sanitizeBrandUrl(import.meta.env.VITE_BRAND_WEBSITE_URL),
    supportEmail: import.meta.env.VITE_BRAND_SUPPORT_EMAIL || "cadence@example.com",
    primaryColor: sanitizeBrandColor(import.meta.env.VITE_BRAND_PRIMARY_COLOR, DEFAULT_PRIMARY),
    accentColor: sanitizeBrandColor(import.meta.env.VITE_BRAND_ACCENT_COLOR, DEFAULT_ACCENT),
    footerText: import.meta.env.VITE_BRAND_FOOTER_TEXT || "",
    hasOverrides: false,
  };
}

/** @deprecated Prefer useBrand() — kept for modules that read brand synchronously
 *  before the provider mounts (should be rare). Mirrors Vite defaults. */
export const brand: ResolvedBranding = viteBrandDefaults();

const BrandContext = createContext<ResolvedBranding>(brand);

function applyCssVars(b: ResolvedBranding): void {
  const root = document.documentElement;
  root.style.setProperty("--cadence-yellow", b.primaryColor);
  root.style.setProperty("--cadence-cyan", b.accentColor);
  // Derive a soft accent tint for gradients (8% approx via color-mix when supported).
  root.style.setProperty(
    "--cadence-cyan-tint",
    `color-mix(in srgb, ${b.accentColor} 12%, #ffffff)`,
  );
}

export function BrandProvider({ children }: { children: ReactNode }) {
  const [value, setValue] = useState<ResolvedBranding>(viteBrandDefaults());

  useEffect(() => {
    let cancelled = false;
    fetch("/v1/branding")
      .then(async (r) => {
        if (!r.ok) return null;
        return (await r.json()) as ResolvedBranding;
      })
      .then((data) => {
        if (cancelled || !data) return;
        const next: ResolvedBranding = {
          brandName: data.brandName || viteBrandDefaults().brandName,
          tagline: data.tagline ?? "",
          logoUrl: sanitizeBrandUrl(data.logoUrl),
          websiteUrl: sanitizeBrandUrl(data.websiteUrl),
          supportEmail: data.supportEmail || viteBrandDefaults().supportEmail,
          primaryColor: sanitizeBrandColor(data.primaryColor, viteBrandDefaults().primaryColor),
          accentColor: sanitizeBrandColor(data.accentColor, viteBrandDefaults().accentColor),
          footerText: data.footerText ?? "",
          hasOverrides: !!data.hasOverrides,
        };
        setValue(next);
        applyCssVars(next);
      })
      .catch(() => {
        /* keep Vite defaults */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    applyCssVars(value);
  }, [value]);

  return <BrandContext.Provider value={value}>{children}</BrandContext.Provider>;
}

export function useBrand(): ResolvedBranding {
  return useContext(BrandContext);
}

/** Simple calendar mark used when no logo URL is configured. */
export function BrandMark({
  size = 22,
  title,
  logoUrl,
}: {
  size?: number;
  title?: string;
  /** When set (including ""), use this URL instead of BrandContext — for live preview. */
  logoUrl?: string;
}) {
  const b = useBrand();
  const label = title ?? b.brandName;
  const src = logoUrl !== undefined ? logoUrl : b.logoUrl;
  if (src) {
    return <img src={src} alt={label} width={size} height={size} />;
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
