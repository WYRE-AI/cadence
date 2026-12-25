ALTER TABLE "event_types" ADD COLUMN IF NOT EXISTS "reminder_offsets" integer[] NOT NULL DEFAULT '{1440}';
ALTER TABLE "bookings" ADD COLUMN IF NOT EXISTS "reminders_sent" jsonb NOT NULL DEFAULT '[]';
