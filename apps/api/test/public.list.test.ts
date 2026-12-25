import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestDb, type TestDb } from "./helpers/pg.js";
import { makeDb, type Db } from "../src/db.js";
import { listPublicEventTypesByOwnerSlug } from "../src/services/public.js";

let tdb: TestDb;
let db: Db;

beforeAll(async () => {
  tdb = await startTestDb();
  db = makeDb(tdb.url).db;
  const [u] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,timezone,slug) VALUES ('s','h@example.com','H','UTC','h') RETURNING id`;
  const hostId = u!.id;
  // Two active event types.
  await tdb.sql`INSERT INTO event_types (slug,owner_id,title,description,policy,duration_minutes,granularity,location)
    VALUES ('intro',${hostId},'Intro','A quick intro call','ONE_ON_ONE',30,30,'{"type":"phone","value":"+15555550123"}'::jsonb)`;
  await tdb.sql`INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,granularity,location)
    VALUES ('deep-dive',${hostId},'Deep Dive','ONE_ON_ONE',60,30,'{"type":"google_meet"}'::jsonb)`;
  // One inactive event type — must be excluded.
  await tdb.sql`INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,granularity,location,active)
    VALUES ('retired',${hostId},'Retired','ONE_ON_ONE',30,30,'{"type":"phone"}'::jsonb,false)`;
}, 120_000);
afterAll(async () => { await tdb?.stop(); });

describe("listPublicEventTypesByOwnerSlug", () => {
  it("returns exactly the active event types in the public allowlist shape", async () => {
    const items = await listPublicEventTypesByOwnerSlug(db, "h");
    expect(items).toHaveLength(2);
    const slugs = items.map((i) => i.slug).sort();
    expect(slugs).toEqual(["deep-dive", "intro"]);

    const intro = items.find((i) => i.slug === "intro")!;
    expect(intro).toEqual({
      id: intro.id,
      slug: "intro",
      title: "Intro",
      description: "A quick intro call",
      durationMinutes: 30,
      location: { type: "phone" },
    });
  });

  it("does not leak host/internal fields or the location value", async () => {
    const items = await listPublicEventTypesByOwnerSlug(db, "h");
    for (const item of items) {
      expect(item).not.toHaveProperty("ownerId");
      expect(item).not.toHaveProperty("active");
      expect(item).not.toHaveProperty("policy");
      expect(item).not.toHaveProperty("questions");
      expect(item).not.toHaveProperty("redirectUrl");
    }
    expect(JSON.stringify(items)).not.toContain("+15555550123");
  });

  it("excludes inactive event types", async () => {
    const items = await listPublicEventTypesByOwnerSlug(db, "h");
    expect(items.map((i) => i.slug)).not.toContain("retired");
  });

  it("returns [] for an unknown user slug", async () => {
    const items = await listPublicEventTypesByOwnerSlug(db, "nobody");
    expect(items).toEqual([]);
  });
});
