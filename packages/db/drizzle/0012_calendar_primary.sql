-- A host may now connect more than one calendar (M365 + Google). Mark at most one
-- account per user as the primary, which the availability resolver selects
-- deterministically. The partial unique index enforces "one primary per user".

ALTER TABLE "calendar_accounts"
  ADD COLUMN IF NOT EXISTS "is_primary" boolean NOT NULL DEFAULT false;

CREATE UNIQUE INDEX IF NOT EXISTS "calendar_accounts_one_primary"
  ON "calendar_accounts" ("user_id") WHERE "is_primary";
