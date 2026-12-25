ALTER TABLE "event_types" ADD COLUMN IF NOT EXISTS "workflows" jsonb NOT NULL DEFAULT '[]';
ALTER TABLE "bookings" ADD COLUMN IF NOT EXISTS "workflows_sent" jsonb NOT NULL DEFAULT '[]';
