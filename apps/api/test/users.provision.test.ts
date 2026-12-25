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
  it("matches legacy mixed-case emails instead of inserting a second user", async () => {
    const [legacy] = await tdb.sql<{ id: string }[]>`
      INSERT INTO users (entra_oid, email, name, slug)
      VALUES ('oid-legacy', 'Alice@Example.com', 'Alice', 'alice-legacy')
      RETURNING id`;
    const id = await provisionUser(db, {
      provider: "google",
      subject: "g-legacy",
      email: "alice@example.com",
      name: "Alice",
      emailVerified: true,
      allowEmailLink: true,
    });
    expect(id).toBe(legacy!.id);
    const rows = await tdb.sql<{ google_sub: string; email: string }[]>`
      SELECT google_sub, email FROM users WHERE id = ${legacy!.id}`;
    expect(rows[0]).toMatchObject({ google_sub: "g-legacy", email: "alice@example.com" });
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

  it("links Google onto an existing Entra user when allowEmailLink is true", async () => {
    const [row] = await tdb.sql<{ id: string }[]>`
      INSERT INTO users (entra_oid, email, name, slug)
      VALUES ('oid-link', 'link@example.com', 'Link', 'link-user')
      RETURNING id`;
    const id = await provisionUser(db, {
      provider: "google",
      subject: "g-link",
      email: "link@example.com",
      name: "Link",
      emailVerified: true,
      allowEmailLink: true,
    });
    expect(id).toBe(row!.id);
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
