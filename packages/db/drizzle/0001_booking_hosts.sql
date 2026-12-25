CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE IF NOT EXISTS "booking_hosts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "booking_id" uuid NOT NULL,
  "host_id" uuid NOT NULL,
  "start_utc" timestamp with time zone NOT NULL,
  "end_utc" timestamp with time zone NOT NULL,
  "exclusive" boolean DEFAULT true NOT NULL,
  CONSTRAINT "booking_hosts_booking_id_bookings_id_fk"
    FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE cascade,
  CONSTRAINT "booking_hosts_host_id_users_id_fk"
    FOREIGN KEY ("host_id") REFERENCES "users"("id") ON DELETE cascade
);

ALTER TABLE "booking_hosts" ADD CONSTRAINT "booking_hosts_no_overlap"
  EXCLUDE USING gist (
    "host_id" WITH =,
    tstzrange("start_utc", "end_utc") WITH &&
  ) WHERE ("exclusive");
