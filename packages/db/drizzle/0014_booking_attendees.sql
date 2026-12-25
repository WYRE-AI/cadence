-- Persist a booking's extra calendar attendees (poll yes-voters) so a reschedule
-- can rebuild the replacement calendar event with them instead of dropping them.
ALTER TABLE "bookings" ADD COLUMN "additional_attendees" jsonb NOT NULL DEFAULT '[]';
