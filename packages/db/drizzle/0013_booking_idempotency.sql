-- Idempotency guard: at most one CONFIRMED booking per (event type, slot, invitee).
-- Collapses double-submit / network retries into the original booking instead of
-- creating a duplicate. Partial on status='confirmed' so a cancelled slot can be
-- legitimately re-booked by the same invitee later.
CREATE UNIQUE INDEX "bookings_idem_uq" ON "bookings" ("event_type_id","start_utc","invitee_email") WHERE status = 'confirmed';
