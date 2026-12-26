import { z } from "zod";
import { normalizeHttpUrl, BRAND_HEX_COLOR } from "@cadence/shared";
import {
  normalizeCloudflareTeamDomain,
  CloudflareTeamDomainError,
} from "./auth/cloudflare.js";
import { parseDomainAllowlist } from "./auth/google-workspace.js";

/** Optional brand URL: empty allowed; non-empty must be http(s). */
const brandHttpUrl = z
  .string()
  .default("")
  .transform((v, ctx) => {
    const normalized = normalizeHttpUrl(v);
    if (normalized === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "must be an http(s) URL (javascript:/data: and other schemes are rejected)",
      });
      return z.NEVER;
    }
    return normalized;
  });

const optionalHex = z
  .string()
  .default("")
  .transform((v, ctx) => {
    const trimmed = v.trim();
    if (!trimmed) return "";
    if (!BRAND_HEX_COLOR.test(trimmed)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "must be a #RRGGBB hex color",
      });
      return z.NEVER;
    }
    return trimmed;
  });

const schema = z.object({
  PORT: z.coerce.number().default(3000),
  DATABASE_URL: z.string().default(""),
  REDIS_URL: z.string().default(""),
  TOKEN_ENC_KEY: z.string().default(""),
  ENTRA_TENANT_ID: z.string().default(""),
  ENTRA_CLIENT_ID: z.string().default(""),
  ENTRA_CLIENT_SECRET: z.string().default(""),
  ENTRA_REDIRECT_URI: z.string().default("http://localhost:3000/v1/auth/callback"),
  /**
   * When false, keep ENTRA_* for Microsoft 365 token refresh but do not register
   * Entra staff login. Default true preserves existing Entra-only deployments.
   */
  ENTRA_AUTH_ENABLED: z.string().default("true"),
  /** Google Calendar connect (not staff login). */
  GOOGLE_CLIENT_ID: z.string().default(""),
  GOOGLE_CLIENT_SECRET: z.string().default(""),
  GOOGLE_REDIRECT_URI: z.string().default(""),
  /** Google Workspace OIDC staff login (separate from calendar connect). */
  GOOGLE_AUTH_CLIENT_ID: z.string().default(""),
  GOOGLE_AUTH_CLIENT_SECRET: z.string().default(""),
  GOOGLE_AUTH_REDIRECT_URI: z.string().default(""),
  GOOGLE_AUTH_ALLOWED_DOMAINS: z.string().default(""),
  /** Cloudflare Access Zero Trust staff login. */
  CF_ACCESS_TEAM_DOMAIN: z.string().default(""),
  CF_ACCESS_AUD: z.string().default(""),
  CF_ACCESS_ALLOWED_DOMAINS: z.string().default(""),
  ZOOM_ACCOUNT_ID: z.string().default(""),
  ZOOM_CLIENT_ID: z.string().default(""),
  ZOOM_CLIENT_SECRET: z.string().default(""),
  SESSION_SECRET: z.string().default("dev-session-secret-change-me-please-32b"),
  PUBLIC_BASE_URL: z.string().default("http://localhost:3000"),
  WEB_BASE_URL: z.string().default("http://localhost:5173"),
  WEB_DIST: z.string().default(""),
  RESEND_API_KEY: z.string().default(""),
  EMAIL_FROM: z.string().default("cadence@example.com"),
  EMAIL_REPLY_TO: z.string().default(""),
  /** Display name used in emails and product chrome. */
  BRAND_NAME: z.string().default("Cadence"),
  BRAND_TAGLINE: z.string().default(""),
  /** Optional logo URL for transactional emails. Empty = text wordmark only. */
  BRAND_LOGO_URL: brandHttpUrl,
  /** Optional website linked from email footers. Empty = plain text footer. */
  BRAND_WEBSITE_URL: brandHttpUrl,
  BRAND_SUPPORT_EMAIL: z.string().default(""),
  BRAND_PRIMARY_COLOR: optionalHex,
  BRAND_ACCENT_COLOR: optionalHex,
  BRAND_FOOTER_TEXT: z.string().default(""),
  MCP_SERVICE_TOKEN: z.string().default(""),
  MCP_DEFAULT_OWNER_SLUG: z.string().default(""),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const config = schema.parse(env);

  // Strict Cloudflare team-domain validation at boot when either CF var is set.
  if (config.CF_ACCESS_TEAM_DOMAIN || config.CF_ACCESS_AUD) {
    if (!config.CF_ACCESS_TEAM_DOMAIN || !config.CF_ACCESS_AUD) {
      throw new Error("CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD must both be set to enable Cloudflare Access");
    }
    try {
      // Normalize in place so callers get https://host without path/SSRF tricks.
      (config as { CF_ACCESS_TEAM_DOMAIN: string }).CF_ACCESS_TEAM_DOMAIN =
        normalizeCloudflareTeamDomain(config.CF_ACCESS_TEAM_DOMAIN);
    } catch (err) {
      if (err instanceof CloudflareTeamDomainError) throw new Error(err.message);
      throw err;
    }
  }

  // Default Google Workspace redirect when login is configured.
  if (config.GOOGLE_AUTH_CLIENT_ID && !config.GOOGLE_AUTH_REDIRECT_URI) {
    const base = config.PUBLIC_BASE_URL.replace(/\/$/, "");
    (config as { GOOGLE_AUTH_REDIRECT_URI: string }).GOOGLE_AUTH_REDIRECT_URI =
      `${base}/v1/auth/google-workspace/callback`;
  }

  // Fail closed: Workspace login without a domain allowlist would let any
  // personal @gmail.com account provision as staff (full admin access).
  if (config.GOOGLE_AUTH_CLIENT_ID && config.GOOGLE_AUTH_CLIENT_SECRET) {
    if (parseDomainAllowlist(config.GOOGLE_AUTH_ALLOWED_DOMAINS).length === 0) {
      throw new Error(
        "GOOGLE_AUTH_ALLOWED_DOMAINS is required when Google Workspace auth is enabled",
      );
    }
  }

  return config;
}

/** True when Microsoft Graph refresh credentials are configured. */
export function isEntraEnabled(c: Config): boolean {
  return !!(c.ENTRA_TENANT_ID && c.ENTRA_CLIENT_ID && c.ENTRA_CLIENT_SECRET);
}

function envFlagEnabled(value: string): boolean {
  const v = value.trim().toLowerCase();
  return v !== "false" && v !== "0" && v !== "off" && v !== "no";
}

/** True when Entra staff login should be registered (credentials + flag). */
export function isEntraAuthEnabled(c: Config): boolean {
  return isEntraEnabled(c) && envFlagEnabled(c.ENTRA_AUTH_ENABLED);
}

export function isGoogleWorkspaceAuthEnabled(c: Config): boolean {
  return !!(c.GOOGLE_AUTH_CLIENT_ID && c.GOOGLE_AUTH_CLIENT_SECRET);
}

export function isCloudflareAccessEnabled(c: Config): boolean {
  return !!(c.CF_ACCESS_TEAM_DOMAIN && c.CF_ACCESS_AUD);
}

export function enabledAuthProviders(c: Config): Array<"entra" | "google" | "cloudflare"> {
  const out: Array<"entra" | "google" | "cloudflare"> = [];
  if (isEntraAuthEnabled(c)) out.push("entra");
  if (isGoogleWorkspaceAuthEnabled(c)) out.push("google");
  if (isCloudflareAccessEnabled(c)) out.push("cloudflare");
  return out;
}

export function googleAuthAllowedDomains(c: Config): string[] {
  return parseDomainAllowlist(c.GOOGLE_AUTH_ALLOWED_DOMAINS);
}

export function cloudflareAllowedDomains(c: Config): string[] {
  return parseDomainAllowlist(c.CF_ACCESS_ALLOWED_DOMAINS);
}
