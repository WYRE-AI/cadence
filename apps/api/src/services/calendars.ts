import { eq, and } from "drizzle-orm";
import { DAVClient } from "tsdav";
import * as schema from "@cadence/db";
import type { Db } from "../db.js";
import { encryptToken } from "../crypto.js";

/** A connected calendar as exposed to the admin UI — NEVER the encrypted tokens. */
export interface CalendarSummary {
  id: string;
  provider: string;
  externalId: string;
  isPrimary: boolean;
}

/** List a host's connected calendars (no tokens), oldest first for a stable order. */
export async function listCalendars(db: Db, userId: string): Promise<CalendarSummary[]> {
  const rows = await db.select({
    id: schema.calendarAccounts.id,
    provider: schema.calendarAccounts.provider,
    externalId: schema.calendarAccounts.externalId,
    isPrimary: schema.calendarAccounts.isPrimary,
    createdAt: schema.calendarAccounts.createdAt,
  }).from(schema.calendarAccounts).where(eq(schema.calendarAccounts.userId, userId));
  return rows
    .sort((a, b) => (a.createdAt?.getTime() ?? 0) - (b.createdAt?.getTime() ?? 0))
    .map(({ id, provider, externalId, isPrimary }) => ({ id, provider, externalId, isPrimary }));
}

/**
 * Disconnect a host's calendar (owner-scoped — a row owned by another user is a
 * no-op so it surfaces as 404). Returns whether a row was removed.
 */
export async function disconnectCalendar(db: Db, userId: string, id: string): Promise<boolean> {
  const deleted = await db.delete(schema.calendarAccounts)
    .where(and(eq(schema.calendarAccounts.id, id), eq(schema.calendarAccounts.userId, userId)))
    .returning({ id: schema.calendarAccounts.id });
  return deleted.length > 0;
}

/**
 * Make one of the host's calendars primary, clearing the flag on the others in a
 * single transaction (the partial unique index permits at most one primary per
 * host). Owner-scoped — returns false when the id isn't the host's.
 */
export async function setPrimary(db: Db, userId: string, id: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const target = await tx.query.calendarAccounts.findFirst({
      where: and(eq(schema.calendarAccounts.id, id), eq(schema.calendarAccounts.userId, userId)),
    });
    if (!target) return false;
    // Clear the others FIRST so the partial unique index never sees two primaries.
    await tx.update(schema.calendarAccounts)
      .set({ isPrimary: false })
      .where(eq(schema.calendarAccounts.userId, userId));
    await tx.update(schema.calendarAccounts)
      .set({ isPrimary: true })
      .where(and(eq(schema.calendarAccounts.id, id), eq(schema.calendarAccounts.userId, userId)));
    return true;
  });
}

/**
 * Upsert a connected Google calendar for a host. Keyed on (user_id, provider)
 * like the Entra login upsert, so reconnecting refreshes the tokens/calendar id
 * in place. The first calendar a host ever connects becomes primary.
 */
export async function upsertGoogleAccount(
  db: Db,
  userId: string,
  account: { externalId: string; tokensEncrypted: string },
): Promise<void> {
  const existing = await db.query.calendarAccounts.findMany({
    where: eq(schema.calendarAccounts.userId, userId),
  });
  const isFirst = existing.length === 0;
  await db.insert(schema.calendarAccounts)
    .values({ userId, provider: "google", externalId: account.externalId, tokensEncrypted: account.tokensEncrypted, isPrimary: isFirst })
    .onConflictDoUpdate({
      target: [schema.calendarAccounts.userId, schema.calendarAccounts.provider],
      set: { tokensEncrypted: account.tokensEncrypted, externalId: account.externalId },
    });
}

/** The app-password envelope persisted (encrypted) for a CalDAV account. */
export interface CalDavCredentials {
  serverUrl: string;
  username: string;
  appPassword: string;
  /** Optional: when omitted, the first listed calendar collection is used. */
  calendarUrl?: string;
}

/**
 * Thrown when CalDAV credentials fail to validate (login or calendar discovery).
 * The route maps this to 400 `{error:"caldav_connect_failed"}`. The message is
 * deliberately generic — it NEVER carries the app password.
 */
export class CalDavConnectError extends Error {
  constructor(message = "caldav_connect_failed") {
    super(message);
    this.name = "CalDavConnectError";
  }
}

/**
 * Validate CalDAV creds by logging in and listing the account's calendars,
 * returning their collection URLs. Injectable so the connect path is tested with
 * a fake (no live CalDAV server). The default drives a real tsdav `DAVClient`.
 */
export type CalDavValidator = (creds: {
  serverUrl: string;
  username: string;
  appPassword: string;
}) => Promise<string[]>;

/** Default validator: tsdav login + fetchCalendars → the calendar collection URLs. */
export const defaultCalDavValidator: CalDavValidator = async ({ serverUrl, username, appPassword }) => {
  const dav = new DAVClient({
    serverUrl,
    credentials: { username, password: appPassword },
    authMethod: "Basic",
    defaultAccountType: "caldav",
  });
  await dav.login();
  const calendars = await dav.fetchCalendars();
  return calendars.map((c) => c.url).filter((u): u is string => typeof u === "string" && u.length > 0);
};

/**
 * Connect a host's CalDAV calendar (iCloud / Fastmail / generic) via app password.
 * Validates the creds by listing calendars (fail → `CalDavConnectError`), resolves
 * the calendar URL (the provided one or the first discovered), encrypts the
 * `{serverUrl,username,appPassword,calendarUrl}` envelope, and upserts a
 * `provider='caldav'` account. The first calendar a host connects becomes primary.
 *
 * The app password is encrypted at rest and NEVER returned or logged.
 */
export async function connectCaldav(
  db: Db,
  userId: string,
  creds: CalDavCredentials,
  encKey: string,
  validate: CalDavValidator = defaultCalDavValidator,
): Promise<CalendarSummary> {
  let calendarUrls: string[];
  try {
    calendarUrls = await validate({
      serverUrl: creds.serverUrl,
      username: creds.username,
      appPassword: creds.appPassword,
    });
  } catch {
    // Swallow the underlying error so no credential detail can leak upward.
    throw new CalDavConnectError();
  }

  const calendarUrl = creds.calendarUrl ?? calendarUrls[0];
  if (!calendarUrl) throw new CalDavConnectError();

  const envelope = {
    serverUrl: creds.serverUrl,
    username: creds.username,
    appPassword: creds.appPassword,
    calendarUrl,
  };
  const tokensEncrypted = encryptToken(JSON.stringify(envelope), encKey);

  const existing = await db.query.calendarAccounts.findMany({
    where: eq(schema.calendarAccounts.userId, userId),
  });
  const isFirst = existing.length === 0;

  const [row] = await db.insert(schema.calendarAccounts)
    .values({ userId, provider: "caldav", externalId: calendarUrl, tokensEncrypted, isPrimary: isFirst })
    .onConflictDoUpdate({
      target: [schema.calendarAccounts.userId, schema.calendarAccounts.provider],
      set: { tokensEncrypted, externalId: calendarUrl },
    })
    .returning({
      id: schema.calendarAccounts.id,
      provider: schema.calendarAccounts.provider,
      externalId: schema.calendarAccounts.externalId,
      isPrimary: schema.calendarAccounts.isPrimary,
    });

  // Summary only — never the envelope/app password.
  return { id: row!.id, provider: row!.provider, externalId: row!.externalId, isPrimary: row!.isPrimary };
}
