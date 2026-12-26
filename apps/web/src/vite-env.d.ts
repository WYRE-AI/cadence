/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE_URL?: string;
  readonly VITE_BRAND_NAME?: string;
  readonly VITE_BRAND_TAGLINE?: string;
  readonly VITE_BRAND_LOGO_URL?: string;
  readonly VITE_BRAND_WEBSITE_URL?: string;
  readonly VITE_BRAND_SUPPORT_EMAIL?: string;
  readonly VITE_BRAND_PRIMARY_COLOR?: string;
  readonly VITE_BRAND_ACCENT_COLOR?: string;
  readonly VITE_BRAND_FOOTER_TEXT?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
