import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestDb, type TestDb } from "./helpers/pg.js";
import { makeDb, type Db } from "../src/db.js";
import { provisionUser } from "../src/services/users.js";
import { inspectWhere } from "./helpers/fake-user-where.js";

let tdb: TestDb;
let db: Db;

beforeAll(async () => {
  tdb = await startTestDb();
  db = makeDb(tdb.url).db;
}, 120_000);
afterAll(async () => {
  await tdb?.stop();
});

describe("provisionUser", () => {
  it("rejects Google sign-in against a mixed-case Entra email instead of inserting a second user", async () => {
    await tdb.sql`
      INSERT INTO users (entra_oid, email, name, slug)
      VALUES ('oid-legacy', 'Alice@Example.com', 'Alice', 'alice-legacy')`;
    await expect(
      provisionUser(db, {
        provider: "google",
        subject: "g-legacy",
        email: "alice@example.com",
        name: "Alice",
        emailVerified: true,
        allowEmailLink: true,
      }),
    ).rejects.toThrow(/existing account by email/);
    const rows = await tdb.sql<{ google_sub: string | null; entra_oid: string }[]>`
      SELECT google_sub, entra_oid FROM users WHERE entra_oid = 'oid-legacy'`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ google_sub: null, entra_oid: "oid-legacy" });
  });

  it("does not link Entra onto an existing email when allowEmailLink is false", async () => {
    await tdb.sql`
      INSERT INTO users (google_sub, email, name, slug)
      VALUES ('g-only', 'host@example.com', 'Host', 'host-only')`;
    await expect(
      provisionUser(db, {
        provider: "entra",
        subject: "oid-new",
        email: "host@example.com",
        name: "Host",
        emailVerified: true,
        allowEmailLink: false,
      }),
    ).rejects.toThrow(/authoritative verified email/);
    const rows = await tdb.sql<{ entra_oid: string | null }[]>`
      SELECT entra_oid FROM users WHERE email = 'host@example.com'`;
    expect(rows[0]!.entra_oid).toBeNull();
  });

  it("does not link Google onto an existing Entra user by email", async () => {
    await tdb.sql`
      INSERT INTO users (entra_oid, email, name, slug)
      VALUES ('oid-link', 'link@example.com', 'Link', 'link-user')`;
    await expect(
      provisionUser(db, {
        provider: "google",
        subject: "g-link",
        email: "link@example.com",
        name: "Link",
        emailVerified: true,
        allowEmailLink: true,
      }),
    ).rejects.toThrow(/existing account by email/);
    const rows = await tdb.sql<{ google_sub: string | null; entra_oid: string }[]>`
      SELECT google_sub, entra_oid FROM users WHERE email = 'link@example.com'`;
    expect(rows[0]).toMatchObject({ google_sub: null, entra_oid: "oid-link" });
  });

  it("does not link Cloudflare onto an existing Entra user by email", async () => {
    await tdb.sql`
      INSERT INTO users (entra_oid, email, name, slug)
      VALUES ('oid-cf-link', 'cf-link@example.com', 'CF Link', 'cf-link-user')`;
    await expect(
      provisionUser(db, {
        provider: "cloudflare",
        subject: "cf-link",
        email: "cf-link@example.com",
        name: "CF Link",
        emailVerified: true,
        allowEmailLink: true,
      }),
    ).rejects.toThrow(/existing account by email/);
    const rows = await tdb.sql<{ cloudflare_sub: string | null; entra_oid: string }[]>`
      SELECT cloudflare_sub, entra_oid FROM users WHERE email = 'cf-link@example.com'`;
    expect(rows[0]).toMatchObject({ cloudflare_sub: null, entra_oid: "oid-cf-link" });
  });

  it("does not link Google onto an existing Cloudflare user by email", async () => {
    await tdb.sql`
      INSERT INTO users (cloudflare_sub, email, name, slug)
      VALUES ('cf-only-link', 'cf-only@example.com', 'CF Only', 'cf-only-user')`;
    await expect(
      provisionUser(db, {
        provider: "google",
        subject: "g-on-cf",
        email: "cf-only@example.com",
        name: "CF Only",
        emailVerified: true,
        allowEmailLink: true,
      }),
    ).rejects.toThrow(/existing account by email/);
    const rows = await tdb.sql<{ google_sub: string | null; cloudflare_sub: string }[]>`
      SELECT google_sub, cloudflare_sub FROM users WHERE email = 'cf-only@example.com'`;
    expect(rows[0]).toMatchObject({ google_sub: null, cloudflare_sub: "cf-only-link" });
  });

  it("completes sign-in when email lookup finds the same subject after a missed subject lookup", async () => {
    const row = {
      id: "user-race",
      entraOid: null,
      googleSub: null,
      cloudflareSub: "cf-race",
      email: "race@example.com",
      name: "Race",
      slug: "race-user",
      timezone: "UTC",
    };
    const updates: Array<Record<string, unknown>> = [];
    const fakeDb = {
      query: {
        users: {
          findFirst: async () => undefined,
          findMany: async () => [row],
        },
      },
      update: () => ({
        set: (vals: Record<string, unknown>) => ({
          where: async () => {
            updates.push(vals);
            Object.assign(row, vals);
          },
        }),
      }),
    };
    const id = await provisionUser(fakeDb as unknown as Db, {
      provider: "cloudflare",
      subject: "cf-race",
      email: "race@example.com",
      name: "Race Updated",
      emailVerified: true,
      allowEmailLink: true,
    });
    expect(id).toBe("user-race");
    expect(row.cloudflareSub).toBe("cf-race");
    expect(row.name).toBe("Race Updated");
    expect(updates[0]).toMatchObject({ email: "race@example.com", name: "Race Updated" });
  });

  it("recovers a concurrent Cloudflare insert by reloading the verified provider subject", async () => {
    const row = {
      id: "user-insert-race",
      entraOid: null,
      googleSub: null,
      cloudflareSub: "cf-insert-race",
      email: "insert-race@example.com",
      name: "Race",
      slug: "insert-race",
      timezone: "UTC",
    };
    const decoy = {
      id: "user-email-decoy",
      entraOid: "oid-decoy",
      googleSub: null,
      cloudflareSub: null,
      email: "insert-race@example.com",
      name: "Decoy",
      slug: "insert-race-decoy",
      timezone: "UTC",
    };
    let subjectLookups = 0;
    let emailLookups = 0;
    const findFirstWheres: Array<{ cols: string[]; params: unknown[] }> = [];
    const fakeDb = {
      query: {
        users: {
          findFirst: async ({ where }: { where: unknown }) => {
            const seen = inspectWhere(where);
            findFirstWheres.push(seen);
            if (seen.cols.includes("email")) {
              throw new Error("recovery must not look up by email");
            }
            subjectLookups += 1;
            // First lookup is the pre-insert subject miss. Later lookups are
            // slug availability, then the post-conflict subject reload.
            if (subjectLookups === 1) return undefined;
            if (subjectLookups === 2) return undefined;
            return row;
          },
          findMany: async () => {
            emailLookups += 1;
            // Pre-insert email lookup misses so the insert race is reached.
            // A later email lookup must not be used to recover the conflict.
            if (emailLookups === 1) return [];
            return [decoy];
          },
        },
      },
      insert: () => ({
        values: () => ({
          returning: async () => {
            throw new Error('duplicate key value violates unique constraint "users_cloudflare_sub_unique"');
          },
        }),
      }),
      update: () => ({
        set: (vals: Record<string, unknown>) => ({
          where: async () => {
            Object.assign(row, vals);
          },
        }),
      }),
    };
    const id = await provisionUser(fakeDb as unknown as Db, {
      provider: "cloudflare",
      subject: "cf-insert-race",
      email: "insert-race@example.com",
      name: "Race Updated",
      emailVerified: true,
      allowEmailLink: true,
    });
    expect(id).toBe("user-insert-race");
    expect(row.cloudflareSub).toBe("cf-insert-race");
    expect(row.name).toBe("Race Updated");
    expect(decoy.cloudflareSub).toBeNull();
    expect(decoy.entraOid).toBe("oid-decoy");
    expect(decoy.name).toBe("Decoy");
    expect(findFirstWheres.every((seen) => !seen.cols.includes("email"))).toBe(true);
    expect(findFirstWheres.at(-1)?.cols).toContain("cloudflare_sub");
    expect(findFirstWheres.at(-1)?.params).toContain("cf-insert-race");
  });

  it("does not recover a Cloudflare insert conflict by email linking", async () => {
    const decoy = {
      id: "user-email-only",
      entraOid: "oid-email-only",
      googleSub: null,
      cloudflareSub: null,
      email: "email-only@example.com",
      name: "Email Only",
      slug: "email-only",
      timezone: "UTC",
    };
    let emailLookups = 0;
    let updated = false;
    const findFirstWheres: Array<{ cols: string[]; params: unknown[] }> = [];
    const conflict = new Error('duplicate key value violates unique constraint "users_email_unique"');
    const fakeDb = {
      query: {
        users: {
          findFirst: async ({ where }: { where: unknown }) => {
            const seen = inspectWhere(where);
            findFirstWheres.push(seen);
            if (seen.cols.includes("email")) {
              throw new Error("recovery must not look up by email");
            }
            return undefined;
          },
          findMany: async () => {
            emailLookups += 1;
            // The pre-insert lookup misses. A post-conflict email lookup would
            // see the other row; recovery must still rethrow, not link.
            return emailLookups === 1 ? [] : [decoy];
          },
        },
      },
      insert: () => ({
        values: () => ({
          returning: async () => {
            throw conflict;
          },
        }),
      }),
      update: () => ({
        set: () => ({
          where: async () => {
            updated = true;
          },
        }),
      }),
    };
    await expect(
      provisionUser(fakeDb as unknown as Db, {
        provider: "cloudflare",
        subject: "cf-email-only",
        email: "email-only@example.com",
        name: "Cloudflare",
        emailVerified: true,
        allowEmailLink: true,
      }),
    ).rejects.toBe(conflict);
    expect(updated).toBe(false);
    expect(decoy.cloudflareSub).toBeNull();
    expect(decoy.entraOid).toBe("oid-email-only");
    expect(findFirstWheres.every((seen) => !seen.cols.includes("email"))).toBe(true);
    expect(findFirstWheres.at(-1)?.cols).toContain("cloudflare_sub");
    expect(findFirstWheres.at(-1)?.params).toContain("cf-email-only");
  });

  it("keeps sign-in working when normalizing email would collide with a legacy case variant", async () => {
    const [legacy] = await tdb.sql<{ id: string }[]>`
      INSERT INTO users (entra_oid, email, name, slug)
      VALUES ('oid-case-a', 'CaseHost@Example.com', 'Host A', 'case-host-a')
      RETURNING id`;
    await tdb.sql`
      INSERT INTO users (entra_oid, email, name, slug)
      VALUES ('oid-case-b', 'casehost@example.com', 'Host B', 'case-host-b')`;
    const id = await provisionUser(db, {
      provider: "entra",
      subject: "oid-case-a",
      email: "casehost@example.com",
      name: "Host A2",
      emailVerified: true,
      allowEmailLink: false,
    });
    expect(id).toBe(legacy!.id);
    const rows = await tdb.sql<{ email: string; name: string; entra_oid: string }[]>`
      SELECT email, name, entra_oid FROM users WHERE id = ${legacy!.id}`;
    expect(rows[0]).toMatchObject({ email: "CaseHost@Example.com", name: "Host A2", entra_oid: "oid-case-a" });
    const other = await tdb.sql<{ entra_oid: string }[]>`
      SELECT entra_oid FROM users WHERE email = 'casehost@example.com'`;
    expect(other[0]!.entra_oid).toBe("oid-case-b");
  });

  it("rejects a conflicting subject already stored for the provider", async () => {
    await tdb.sql`
      INSERT INTO users (google_sub, email, name, slug)
      VALUES ('g-existing', 'taken@example.com', 'Taken', 'taken-user')`;
    await expect(
      provisionUser(db, {
        provider: "google",
        subject: "g-other",
        email: "taken@example.com",
        name: "Taken",
        emailVerified: true,
        allowEmailLink: true,
      }),
    ).rejects.toThrow(/subject conflict/);
  });
});
