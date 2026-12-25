import { z } from "zod";
import { normalizeHttpUrl } from "@cadence/shared";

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

const schema = z.object({
  PORT: z.coerce.number().default(3000),
  DATABASE_URL: z.string().default(""),
  REDIS_URL: z.string().default(""),
  TOKEN_ENC_KEY: z.string().default(""),
  ENTRA_TENANT_ID: z.string().default(""),
  ENTRA_CLIENT_ID: z.string().default(""),
  ENTRA_CLIENT_SECRET: z.string().default(""),
  ENTRA_REDIRECT_URI: z.string().default("http://localhost:3000/v1/auth/callback"),
  GOOGLE_CLIENT_ID: z.string().default(""),
  GOOGLE_CLIENT_SECRET: z.string().default(""),
  GOOGLE_REDIRECT_URI: z.string().default(""),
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
  /** Optional logo URL for transactional emails. Empty = text wordmark only. */
  BRAND_LOGO_URL: brandHttpUrl,
  /** Optional website linked from email footers. Empty = plain text footer. */
  BRAND_WEBSITE_URL: brandHttpUrl,
  MCP_SERVICE_TOKEN: z.string().default(""),
  MCP_DEFAULT_OWNER_SLUG: z.string().default(""),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return schema.parse(env);
}
