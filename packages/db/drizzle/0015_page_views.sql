-- Booking-page view beacon rows, for view -> booking conversion analytics.
CREATE TABLE "page_views" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "event_type_id" uuid NOT NULL REFERENCES "event_types"("id"),
  "viewed_at" timestamptz NOT NULL DEFAULT now()
);
-- Analytics reads are owner+range scoped; this covers the range scan per event type.
CREATE INDEX "page_views_et_viewed_idx" ON "page_views" ("event_type_id", "viewed_at");
