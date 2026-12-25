ALTER TABLE "event_types" ADD COLUMN IF NOT EXISTS "questions" jsonb NOT NULL DEFAULT '[]';
