import { sql } from "drizzle-orm";
import {
  pgTable, uuid, text, integer, timestamp, jsonb, boolean, primaryKey, unique, uniqueIndex,
} from "drizzle-orm/pg-core";

/** Shorthand for the standard `id uuid PRIMARY KEY DEFAULT gen_random_uuid()` column. */
const id = () => uuid("id").defaultRandom().primaryKey();

/** Shorthand for `created_at timestamptz NOT NULL DEFAULT now()`. */
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

/** Shorthand for any `timestamptz NOT NULL` column. */
const tstz = (name: string) => timestamp(name, { withTimezone: true }).notNull();

export const users = pgTable("users", {
  id: id(),
  /** Microsoft Entra object id — nullable so Google/Cloudflare-only users can exist. */
  entraOid: text("entra_oid").unique(),
  /** Google Workspace OIDC `sub` — distinct from Google Calendar connect. */
  googleSub: text("google_sub").unique(),
  /** Cloudflare Access JWT `sub` (or stable identity claim). */
  cloudflareSub: text("cloudflare_sub").unique(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  timezone: text("timezone").notNull().default("UTC"),
  slug: text("slug").notNull().unique(),
  createdAt: createdAt(),
});

/** Single-row branding overrides. Null columns fall through to BRAND_* env defaults. */
export const brandingSettings = pgTable("branding_settings", {
  id: integer("id").primaryKey(),
  brandName: text("brand_name"),
  tagline: text("tagline"),
  logoUrl: text("logo_url"),
  websiteUrl: text("website_url"),
  supportEmail: text("support_email"),
  primaryColor: text("primary_color"),
  accentColor: text("accent_color"),
  footerText: text("footer_text"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  updatedBy: text("updated_by"),
});

export const calendarAccounts = pgTable("calendar_accounts", {
  id: id(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(), // 'm365' | 'google' | 'caldav'
  externalId: text("external_id").notNull(),
  tokensEncrypted: text("tokens_encrypted").notNull(),
  syncState: jsonb("sync_state"),
  isPrimary: boolean("is_primary").notNull().default(false),
  createdAt: createdAt(),
}, (t) => ({ uq: unique("calendar_accounts_user_provider_uq").on(t.userId, t.provider) }));

export const eventTypes = pgTable("event_types", {
  id: id(),
  slug: text("slug").notNull(),
  ownerId: uuid("owner_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  description: text("description"),
  policy: text("policy").notNull(),
  durationMinutes: integer("duration_minutes").notNull(),
  bufferBefore: integer("buffer_before").notNull().default(0),
  bufferAfter: integer("buffer_after").notNull().default(0),
  minNotice: integer("min_notice").notNull().default(0),
  granularity: integer("granularity").notNull().default(30),
  capacity: integer("capacity"),
  maxPerDay: integer("max_per_day"),
  redirectUrl: text("redirect_url"),
  location: jsonb("location").notNull(),
  reminderOffsets: integer("reminder_offsets").array().notNull().default(sql`'{1440}'::integer[]`),
  questions: jsonb("questions").notNull().default("[]"),
  workflows: jsonb("workflows").notNull().default("[]"),
  active: boolean("active").notNull().default(true),
  createdAt: createdAt(),
}, (t) => ({ ownerSlugUq: unique("event_types_owner_slug_uq").on(t.ownerId, t.slug) }));

export const eventTypeHosts = pgTable("event_type_hosts", {
  eventTypeId: uuid("event_type_id").notNull().references(() => eventTypes.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
}, (t) => [primaryKey({ columns: [t.eventTypeId, t.userId] })]);

export const availabilitySchedules = pgTable("availability_schedules", {
  id: id(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  timezone: text("timezone").notNull(),
  weekly: jsonb("weekly").notNull(),
  overrides: jsonb("overrides").notNull().default("[]"),
});

export const bookings = pgTable("bookings", {
  id: id(),
  eventTypeId: uuid("event_type_id").notNull().references(() => eventTypes.id),
  startUtc: tstz("start_utc"),
  endUtc: tstz("end_utc"),
  status: text("status").notNull().default("confirmed"),
  inviteeName: text("invitee_name").notNull(),
  inviteeEmail: text("invitee_email").notNull(),
  inviteeTimezone: text("invitee_timezone").notNull(),
  notes: text("notes"),
  meetingUrl: text("meeting_url"),
  hostIds: jsonb("host_ids").notNull(),
  /** Extra calendar attendees beyond the invitee (poll yes-voters); carried across reschedule. */
  additionalAttendees: jsonb("additional_attendees").notNull().default("[]"),
  externalRefs: jsonb("external_refs").notNull().default("[]"),
  remindersSent: jsonb("reminders_sent").notNull().default("[]"),
  workflowsSent: jsonb("workflows_sent").notNull().default("[]"),
  rescheduleToken: text("reschedule_token").notNull().unique(),
  cancelToken: text("cancel_token").notNull().unique(),
  createdAt: createdAt(),
}, (t) => ({
  // Idempotency: at most one CONFIRMED booking per (event type, slot, invitee), so a
  // double-submit / network retry collapses into the original instead of duplicating.
  // Partial (status='confirmed') so a cancelled slot can be legitimately re-booked.
  idemUq: uniqueIndex("bookings_idem_uq").on(t.eventTypeId, t.startUtc, t.inviteeEmail).where(sql`status = 'confirmed'`),
}));

/** Booking-page view beacons (public, event-type-validated) for conversion analytics. */
export const pageViews = pgTable("page_views", {
  id: id(),
  eventTypeId: uuid("event_type_id").notNull().references(() => eventTypes.id),
  viewedAt: timestamp("viewed_at", { withTimezone: true }).notNull().defaultNow(),
});

export const bookingAnswers = pgTable("booking_answers", {
  id: id(),
  bookingId: uuid("booking_id").notNull().references(() => bookings.id, { onDelete: "cascade" }),
  question: text("question").notNull(),
  answer: text("answer").notNull(),
});

export const roundRobinState = pgTable("round_robin_state", {
  eventTypeId: uuid("event_type_id").notNull().references(() => eventTypes.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  assignmentCount: integer("assignment_count").notNull().default(0),
}, (t) => [primaryKey({ columns: [t.eventTypeId, t.userId] })]);

export const bookingHosts = pgTable("booking_hosts", {
  id: id(),
  bookingId: uuid("booking_id").notNull().references(() => bookings.id, { onDelete: "cascade" }),
  hostId: uuid("host_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  startUtc: tstz("start_utc"),
  endUtc: tstz("end_utc"),
  exclusive: boolean("exclusive").notNull().default(true),
});

export const polls = pgTable("polls", {
  id: id(),
  eventTypeId: uuid("event_type_id").notNull().references(() => eventTypes.id, { onDelete: "cascade" }),
  createdBy: uuid("created_by").notNull().references(() => users.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  status: text("status").notNull().default("open"), // 'open' | 'finalized' | 'cancelled'
  winningOptionId: uuid("winning_option_id"),
  bookingId: uuid("booking_id").references(() => bookings.id),
  createdAt: createdAt(),
});

export const pollOptions = pgTable("poll_options", {
  id: id(),
  pollId: uuid("poll_id").notNull().references(() => polls.id, { onDelete: "cascade" }),
  startUtc: tstz("start_utc"),
  endUtc: tstz("end_utc"),
});

export const pollVotes = pgTable("poll_votes", {
  id: id(),
  pollId: uuid("poll_id").notNull().references(() => polls.id, { onDelete: "cascade" }),
  optionId: uuid("option_id").notNull().references(() => pollOptions.id, { onDelete: "cascade" }),
  voterName: text("voter_name").notNull(),
  voterEmail: text("voter_email").notNull(),
  response: text("response").notNull(), // 'yes' | 'no' | 'maybe'
  createdAt: createdAt(),
}, (t) => ({ optionVoterUq: unique("poll_votes_option_voter_uq").on(t.optionId, t.voterEmail) }));

export const routingForms = pgTable("routing_forms", {
  id: id(),
  ownerId: uuid("owner_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  slug: text("slug").notNull(),
  title: text("title").notNull(),
  questions: jsonb("questions").notNull().default("[]"),
  rules: jsonb("rules").notNull().default("[]"),
  fallback: jsonb("fallback"),
  active: boolean("active").notNull().default(true),
  createdAt: createdAt(),
}, (t) => ({ ownerSlugUq: unique("routing_forms_owner_slug_uq").on(t.ownerId, t.slug) }));
