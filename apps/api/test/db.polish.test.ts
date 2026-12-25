import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestDb, type TestDb } from "./helpers/pg.js";

let db: TestDb;
beforeAll(async () => { db = await startTestDb(); }, 120_000);
afterAll(async () => { await db?.stop(); });

describe("users.slug", () => {
  it("round-trips and rejects duplicates", async () => {
    const [u] = await db.sql<{ id: string; slug: string }[]>`
      INSERT INTO users (entra_oid,email,name,slug) VALUES ('p1','pat@example.com','Pat','pat') RETURNING id, slug`;
    expect(u!.slug).toBe("pat");
    await expect(
      db.sql`INSERT INTO users (entra_oid,email,name,slug) VALUES ('p2','pat2@example.com','Pat 2','pat')`,
    ).rejects.toThrow(/users_slug_uq|duplicate key/i);
  });

  it("rejects NULL slug", async () => {
    await expect(
      db.sql`INSERT INTO users (entra_oid,email,name) VALUES ('p3','noslug@example.com','No Slug')`,
    ).rejects.toThrow(/not-null|null value/i);
  });
});

describe("event_types.max_per_day / redirect_url", () => {
  it("default NULL and round-trip", async () => {
    const [u] = await db.sql<{ id: string }[]>`
      INSERT INTO users (entra_oid,email,name,slug) VALUES ('p4','owner@example.com','Owner','owner') RETURNING id`;
    const [et1] = await db.sql<{ max_per_day: number | null; redirect_url: string | null }[]>`
      INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,location)
      VALUES ('intro',${u!.id},'Intro','ONE_ON_ONE',30,'{"type":"teams"}'::jsonb)
      RETURNING max_per_day, redirect_url`;
    expect(et1!.max_per_day).toBeNull();
    expect(et1!.redirect_url).toBeNull();
    const [et2] = await db.sql<{ max_per_day: number; redirect_url: string }[]>`
      INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,location,max_per_day,redirect_url)
      VALUES ('intro2',${u!.id},'Intro 2','ONE_ON_ONE',30,'{"type":"teams"}'::jsonb,3,'https://example.com/thanks')
      RETURNING max_per_day, redirect_url`;
    expect(et2!.max_per_day).toBe(3);
    expect(et2!.redirect_url).toBe("https://example.com/thanks");
  });
});

describe("event_types (owner_id, slug) uniqueness", () => {
  it("rejects duplicate slug per owner, allows same slug across owners", async () => {
    const [a] = await db.sql<{ id: string }[]>`
      INSERT INTO users (entra_oid,email,name,slug) VALUES ('p5','alice@example.com','Alice','alice') RETURNING id`;
    const [b] = await db.sql<{ id: string }[]>`
      INSERT INTO users (entra_oid,email,name,slug) VALUES ('p6','bob@example.com','Bob','bob') RETURNING id`;
    await db.sql`
      INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,location)
      VALUES ('chat',${a!.id},'Chat','ONE_ON_ONE',30,'{"type":"teams"}'::jsonb)`;
    await expect(
      db.sql`
        INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,location)
        VALUES ('chat',${a!.id},'Chat Again','ONE_ON_ONE',30,'{"type":"teams"}'::jsonb)`,
    ).rejects.toThrow(/event_types_owner_slug_uq|duplicate key/i);
    await expect(
      db.sql`
        INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,location)
        VALUES ('chat',${b!.id},'Bob Chat','ONE_ON_ONE',30,'{"type":"teams"}'::jsonb)`,
    ).resolves.toBeDefined();
  });
});
