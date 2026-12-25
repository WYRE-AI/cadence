CREATE TABLE IF NOT EXISTS "routing_forms" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "owner_id" uuid NOT NULL,
  "slug" text NOT NULL,
  "title" text NOT NULL,
  "questions" jsonb DEFAULT '[]' NOT NULL,
  "rules" jsonb DEFAULT '[]' NOT NULL,
  "fallback" jsonb,
  "active" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "routing_forms_owner_id_users_id_fk"
    FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE cascade,
  CONSTRAINT "routing_forms_owner_slug_uq" UNIQUE("owner_id","slug")
);
