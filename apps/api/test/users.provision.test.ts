import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestDb, type TestDb } from "./helpers/pg.js";
import { makeDb, type Db } from "../src/db.js";
import { provisionUser } from "../src/services/users.js";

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
