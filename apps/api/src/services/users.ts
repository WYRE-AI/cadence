import { and, eq, isNull, or, sql } from "drizzle-orm";
import * as schema from "@cadence/db";
import type { AuthProviderId } from "@cadence/shared";
import type { Db } from "../db.js";

export interface ProvisionedUser {
  id: string;
  /** Contact email this call settled on. A refused claim keeps the stored address. */
  email: string;
}

export interface ProvisionIdentity {
  provider: AuthProviderId;
  subject: string;
  email: string;
  name: string;
  /**
   * When true, the identity may be provisioned. Callers MUST only set this
   * after verifying the IdP email (Google email_verified, Cloudflare Access
   * JWT, Entra id_token).
   */
  emailVerified: boolean;
  /**
   * When true, the caller asserts the IdP is authoritative for this mailbox.
   * Cross-provider email auto-linking is still refused: a row that already
   * carries any provider identity is never bound to a second provider by
   * email. Entra never sets this flag (match existing hosts by oid only).
   * Known-subject sign-in does not use this flag.
   */
  allowEmailLink: boolean;
}

/** Lowercased, [a-z0-9-]-only slug base from the email local part; "user" if nothing survives. */
export function slugBase(email: string): string {
  return email.split("@")[0]!.toLowerCase().replace(/[^a-z0-9-]/g, "") || "user";
}

/** First free slug among `base`, `base-2`, `base-3`, ... */
export async function availableSlug(db: Db, email: string): Promise<string> {
  const base = slugBase(email);
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? base : `${base}-${n}`;
    const clash = await db.query.users.findFirst({ where: eq(schema.users.slug, candidate) });
    if (!clash) return candidate;
  }
}

function subjectColumn(provider: AuthProviderId) {
  switch (provider) {
    case "entra":
      return schema.users.entraOid;
    case "google":
      return schema.users.googleSub;
    case "cloudflare":
      return schema.users.cloudflareSub;
    default: {
      const _exhaustive: never = provider;
      throw new Error(`unknown auth provider: ${String(_exhaustive)}`);
    }
  }
}

function subjectValue(provider: AuthProviderId, subject: string): Partial<typeof schema.users.$inferInsert> {
  switch (provider) {
    case "entra":
      return { entraOid: subject };
    case "google":
      return { googleSub: subject };
    case "cloudflare":
      return { cloudflareSub: subject };
    default: {
      const _exhaustive: never = provider;
      throw new Error(`unknown auth provider: ${String(_exhaustive)}`);
    }
  }
}

function readSubject(
  user: typeof schema.users.$inferSelect,
  provider: AuthProviderId,
): string | null {
  switch (provider) {
    case "entra":
      return user.entraOid;
    case "google":
      return user.googleSub;
    case "cloudflare":
      return user.cloudflareSub;
    default: {
      const _exhaustive: never = provider;
      throw new Error(`unknown auth provider: ${String(_exhaustive)}`);
    }
  }
}

const SUBJECT_CONFLICT = "identity subject conflict for existing email";
const EMAIL_LINK_REFUSED = "cannot link provider onto an existing account by email";

function hasAnyProviderIdentity(user: typeof schema.users.$inferSelect): boolean {
  return !!(user.entraOid || user.googleSub || user.cloudflareSub);
}

function errorText(err: unknown): string {
  if (err instanceof Error) {
    const cause = "cause" in err ? errorText(err.cause) : "";
    return `${err.message} ${cause}`;
  }
  return typeof err === "string" ? err : "";
}

function isEmailUniqueViolation(err: unknown): boolean {
  return /users_email_unique|duplicate key/i.test(errorText(err));
}

function isUniqueViolation(err: unknown): boolean {
  return /duplicate key|unique constraint/i.test(errorText(err));
}

/**
 * Refresh profile for a known subject. Email is normalized only when no other
 * row already holds that exact value. A legacy case-variant collision must not
 * block sign-in: keep the stored email and still update the name. Never merge
 * hosts by email.
 */
async function refreshKnownSubject(
  db: Db,
  user: typeof schema.users.$inferSelect,
  email: string,
  name: string,
): Promise<ProvisionedUser> {
  const holders = await db.query.users.findMany({
    where: eq(schema.users.email, email),
  });
  const collides = holders.some((row) => row.id !== user.id);
  const nextEmail = collides ? user.email : email;
  try {
    await db
      .update(schema.users)
      .set({ email: nextEmail, name })
      .where(eq(schema.users.id, user.id));
    return { id: user.id, email: nextEmail };
  } catch (err) {
    if (!isEmailUniqueViolation(err) || nextEmail === user.email) throw err;
    await db
      .update(schema.users)
      .set({ name })
      .where(eq(schema.users.id, user.id));
    return { id: user.id, email: user.email };
  }
}

/**
 * Find-or-create a staff user for an authenticated IdP identity.
 *
 * Match order:
 * 1. Provider subject column (entra_oid / google_sub / cloudflare_sub)
 * 2. Insert a new user when the email is unused
 *
 * Email is never used to attach a second provider onto an existing host row
 * (Entra ↔ Google ↔ Cloudflare). Unverified emails never match. If a verified
 * email belongs to a row that already has a *different* subject for this
 * provider, reject rather than overwrite. Email lookup is case-insensitive so
 * a mixed-case collision fails closed instead of inserting a duplicate.
 */
export async function provisionUser(db: Db, identity: ProvisionIdentity): Promise<string> {
  return (await provisionUserAccount(db, identity)).id;
}

/** Same lookup as {@link provisionUser}, and returns the email this call stored. */
export async function provisionUserAccount(db: Db, identity: ProvisionIdentity): Promise<ProvisionedUser> {
  const email = identity.email.trim().toLowerCase();
  if (!email) throw new Error("provisionUser: empty email");
  if (!identity.emailVerified) throw new Error("provisionUser: email must be verified");

  const bySubject = await db.query.users.findFirst({
    where: eq(subjectColumn(identity.provider), identity.subject),
  });
  if (bySubject) {
    return refreshKnownSubject(db, bySubject, email, identity.name);
  }

  const matches = await db.query.users.findMany({
    where: sql`lower(${schema.users.email}) = ${email}`,
  });
  if (matches.length > 1) {
    throw new Error("ambiguous email match for provisionUser");
  }
  const byEmail = matches[0];
  if (byEmail) {
    const existingSub = readSubject(byEmail, identity.provider);
    // Concurrent first sign-in: the other request may have inserted this same
    // subject after our subject lookup. Treat that as known-subject sign-in
    // even when this provider does not email-link.
    if (existingSub === identity.subject) {
      return refreshKnownSubject(db, byEmail, email, identity.name);
    }
    if (!identity.allowEmailLink) {
      throw new Error("cannot link provider without an authoritative verified email");
    }
    if (existingSub && existingSub !== identity.subject) {
      throw new Error(SUBJECT_CONFLICT);
    }
    // Fail closed: never bind Google/Cloudflare/Entra credentials onto a row
    // that already has another provider identity via a mutable email match.
    if (hasAnyProviderIdentity(byEmail)) {
      throw new Error(EMAIL_LINK_REFUSED);
    }
    const subCol = subjectColumn(identity.provider);
    const updated = await db
      .update(schema.users)
      .set({
        email,
        name: identity.name,
        ...subjectValue(identity.provider, identity.subject),
      })
      .where(
        and(
          eq(schema.users.id, byEmail.id),
          or(isNull(subCol), eq(subCol, identity.subject)),
        ),
      )
      .returning({ id: schema.users.id });
    if (!updated[0]) throw new Error(SUBJECT_CONFLICT);
    return { id: byEmail.id, email };
  }

  try {
    const [created] = await db
      .insert(schema.users)
      .values({
        email,
        name: identity.name,
        slug: await availableSlug(db, email),
        ...subjectValue(identity.provider, identity.subject),
      })
      .returning({ id: schema.users.id });
    return { id: created!.id, email };
  } catch (err) {
    // Concurrent first sign-in can lose the insert race on the provider
    // subject. Recover only by that verified (provider, subject) — never by
    // email linking. Any other insert failure is rethrown.
    if (!isUniqueViolation(err)) throw err;
    const raced = await db.query.users.findFirst({
      where: eq(subjectColumn(identity.provider), identity.subject),
    });
    if (raced) return refreshKnownSubject(db, raced, email, identity.name);
    throw err;
  }
}
