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
