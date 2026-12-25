ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "slug" text;
-- backfill: email local-part, lowercased, non [a-z0-9-] stripped; dedupe with -2, -3, …
UPDATE "users" u SET "slug" = sub.slug FROM (
  SELECT id, base || CASE WHEN rn = 1 THEN '' ELSE '-' || rn::text END AS slug FROM (
    SELECT id, regexp_replace(lower(split_part(email, '@', 1)), '[^a-z0-9-]', '', 'g') AS base,
           row_number() OVER (PARTITION BY regexp_replace(lower(split_part(email, '@', 1)), '[^a-z0-9-]', '', 'g') ORDER BY created_at) AS rn
    FROM "users") s
) sub WHERE u.id = sub.id AND u."slug" IS NULL;
ALTER TABLE "users" ALTER COLUMN "slug" SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "users_slug_uq" ON "users" ("slug");

ALTER TABLE "event_types" ADD COLUMN IF NOT EXISTS "max_per_day" integer;
ALTER TABLE "event_types" ADD COLUMN IF NOT EXISTS "redirect_url" text;
-- dedupe (owner_id, slug) before constraining: suffix later duplicates
UPDATE "event_types" e SET "slug" = e."slug" || '-' || sub.rn::text FROM (
  SELECT id, row_number() OVER (PARTITION BY owner_id, slug ORDER BY created_at) AS rn FROM "event_types"
) sub WHERE e.id = sub.id AND sub.rn > 1;
CREATE UNIQUE INDEX IF NOT EXISTS "event_types_owner_slug_uq" ON "event_types" ("owner_id", "slug");
