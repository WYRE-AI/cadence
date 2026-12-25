import { and, eq, isNull, or, sql } from "drizzle-orm";
import * as schema from "@cadence/db";
import type { AuthProviderId } from "@cadence/shared";
import type { Db } from "../db.js";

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
   * When true, a *new* subject may be linked onto an existing row that shares
   * this email. Requires the IdP to be authoritative for current mailbox
   * ownership:
   * - Google Workspace: `email_verified` plus matching `hd`
   * - Cloudflare Access: email from the verified Access JWT
   * - Entra: ID token `email` claim present (preferred_username alone is not enough)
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

/**
 * Find-or-create a staff user for an authenticated IdP identity.
 *
 * Match order:
 * 1. Provider subject column (entra_oid / google_sub / cloudflare_sub)
 * 2. Authoritative verified email (link provider subject onto the existing row)
 * 3. Insert a new user
 *
 * Unverified emails never match by email (hijack prevention). If a verified
 * email belongs to a row that already has a *different* subject for this
 * provider, reject rather than overwrite. Email lookup is case-insensitive so
 * legacy mixed-case rows still match. The link write is conditional on the
 * stored subject still being NULL or equal to this identity.
 */
export async function provisionUser(db: Db, identity: ProvisionIdentity): Promise<string> {
  const email = identity.email.trim().toLowerCase();
  if (!email) throw new Error("provisionUser: empty email");
  if (!identity.emailVerified) throw new Error("provisionUser: email must be verified");

  const bySubject = await db.query.users.findFirst({
    where: eq(subjectColumn(identity.provider), identity.subject),
  });
  if (bySubject) {
    await db
      .update(schema.users)
      .set({ email, name: identity.name })
      .where(eq(schema.users.id, bySubject.id));
    return bySubject.id;
  }

  const matches = await db.query.users.findMany({
    where: sql`lower(${schema.users.email}) = ${email}`,
  });
  if (matches.length > 1) {
    throw new Error("ambiguous email match for provisionUser");
  }
  const byEmail = matches[0];
  if (byEmail) {
    if (!identity.allowEmailLink) {
      throw new Error("cannot link provider without an authoritative verified email");
    }
    const existingSub = readSubject(byEmail, identity.provider);
    if (existingSub && existingSub !== identity.subject) {
      throw new Error(SUBJECT_CONFLICT);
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
    return byEmail.id;
  }

  const [created] = await db
    .insert(schema.users)
    .values({
      email,
      name: identity.name,
      slug: await availableSlug(db, email),
      ...subjectValue(identity.provider, identity.subject),
    })
    .returning({ id: schema.users.id });
  return created!.id;
}
