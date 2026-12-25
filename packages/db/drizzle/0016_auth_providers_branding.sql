-- Multi-provider auth identity columns + single-row branding overrides.
-- entra_oid becomes nullable so Google Workspace / Cloudflare Access users
-- can exist without an Entra identity; each provider subject stays unique.

ALTER TABLE "users" ALTER COLUMN "entra_oid" DROP NOT NULL;

ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "google_sub" text;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "cloudflare_sub" text;

CREATE UNIQUE INDEX IF NOT EXISTS "users_google_sub_uq" ON "users" ("google_sub") WHERE "google_sub" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "users_cloudflare_sub_uq" ON "users" ("cloudflare_sub") WHERE "cloudflare_sub" IS NOT NULL;

-- Single-row branding overrides (id must always be 1). Null columns mean
-- "use the BRAND_* environment default".
CREATE TABLE IF NOT EXISTS "branding_settings" (
  "id" integer PRIMARY KEY CHECK ("id" = 1),
  "brand_name" text,
  "tagline" text,
  "logo_url" text,
  "website_url" text,
  "support_email" text,
  "primary_color" text,
  "accent_color" text,
  "footer_text" text,
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "updated_by" text
);

INSERT INTO "branding_settings" ("id") VALUES (1)
  ON CONFLICT ("id") DO NOTHING;
