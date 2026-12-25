CREATE TABLE IF NOT EXISTS "polls" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "event_type_id" uuid NOT NULL,
  "created_by" uuid NOT NULL,
  "title" text NOT NULL,
  "status" text DEFAULT 'open' NOT NULL,
  "winning_option_id" uuid,
  "booking_id" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "polls_event_type_id_event_types_id_fk"
    FOREIGN KEY ("event_type_id") REFERENCES "event_types"("id") ON DELETE cascade,
  CONSTRAINT "polls_created_by_users_id_fk"
    FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE cascade,
  CONSTRAINT "polls_booking_id_bookings_id_fk"
    FOREIGN KEY ("booking_id") REFERENCES "bookings"("id")
);

CREATE TABLE IF NOT EXISTS "poll_options" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "poll_id" uuid NOT NULL,
  "start_utc" timestamp with time zone NOT NULL,
  "end_utc" timestamp with time zone NOT NULL,
  CONSTRAINT "poll_options_poll_id_polls_id_fk"
    FOREIGN KEY ("poll_id") REFERENCES "polls"("id") ON DELETE cascade
);

CREATE TABLE IF NOT EXISTS "poll_votes" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "poll_id" uuid NOT NULL,
  "option_id" uuid NOT NULL,
  "voter_name" text NOT NULL,
  "voter_email" text NOT NULL,
  "response" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "poll_votes_poll_id_polls_id_fk"
    FOREIGN KEY ("poll_id") REFERENCES "polls"("id") ON DELETE cascade,
  CONSTRAINT "poll_votes_option_id_poll_options_id_fk"
    FOREIGN KEY ("option_id") REFERENCES "poll_options"("id") ON DELETE cascade,
  CONSTRAINT "poll_votes_option_voter_uq" UNIQUE("option_id","voter_email")
);
