import { eq } from "drizzle-orm";
import * as schema from "@cadence/db";
import type { AuthProviderId } from "@cadence/shared";
import type { Db } from "../db.js";

export interface ProvisionIdentity {
  provider: AuthProviderId;
  subject: string;
  email: string;
  name: string;
  /**
   * When true, an existing user with the same email may be linked to this
   * provider subject. Callers MUST only set this after verifying the IdP
   * email (Google email_verified, Cloudflare Access JWT, Entra id_token).
   */
  emailVerified: boolean;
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

/**
 * Find-or-create a staff user for an authenticated IdP identity.
 *
 * Match order:
 * 1. Provider subject column (entra_oid / google_sub / cloudflare_sub)
 * 2. Verified email (link provider subject onto the existing row)
 * 3. Insert a new user
 *
 * Unverified emails never match by email (hijack prevention). If a verified
 * email belongs to a row that already has a *different* subject for this
 * provider, reject rather than overwrite.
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

  const byEmail = await db.query.users.findFirst({ where: eq(schema.users.email, email) });
  if (byEmail) {
    const existingSub = readSubject(byEmail, identity.provider);
    if (existingSub && existingSub !== identity.subject) {
      throw new Error("identity subject conflict for existing email");
    }
    await db
      .update(schema.users)
      .set({
        email,
        name: identity.name,
        ...subjectValue(identity.provider, identity.subject),
      })
      .where(eq(schema.users.id, byEmail.id));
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
