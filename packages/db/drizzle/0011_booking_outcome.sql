-- Booking outcome statuses: the free-text "bookings"."status" column now also
-- accepts the host-marked outcome values 'completed' and 'no_show' (in addition
-- to the lifecycle values 'confirmed' and 'cancelled'). No column DDL change is
-- needed — this migration records the convention and adds the analytics indexes.

CREATE INDEX IF NOT EXISTS "bookings_event_type_created_idx"
  ON "bookings" ("event_type_id", "created_at");

CREATE INDEX IF NOT EXISTS "bookings_event_type_start_idx"
  ON "bookings" ("event_type_id", "start_utc");
