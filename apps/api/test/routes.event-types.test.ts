import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestDb, type TestDb } from "./helpers/pg.js";
import { makeDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { getPublicEventType, getPublicEventTypeBySlug } from "../src/services/public.js";
import { recordPageView } from "../src/services/analytics.js";
import { loadConfig } from "../src/config.js";

const questions = [{ id: "q1", label: "Company?", type: "text", required: true }];

let tdb: TestDb;
let db: Db;
let eventTypeId: string;
let inactiveEventTypeId: string;
let redirectEventTypeId: string;

beforeAll(async () => {
  tdb = await startTestDb();
  db = makeDb(tdb.url).db;
  const [u] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,timezone,slug) VALUES ('s','h@example.com','H','UTC','h') RETURNING id`;
  const hostId = u!.id;
  const [et] = await tdb.sql<{ id: string }[]>`INSERT INTO event_types (slug,owner_id,title,description,policy,duration_minutes,granularity,location,questions)
    VALUES ('intro',${hostId},'Intro','A quick intro call','ONE_ON_ONE',30,30,'{"type":"phone","value":"+15555550123"}'::jsonb,${tdb.sql.json(questions)}) RETURNING id`;
  eventTypeId = et!.id;
  const [off] = await tdb.sql<{ id: string }[]>`INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,granularity,location,active)
    VALUES ('retired',${hostId},'Retired','ONE_ON_ONE',30,30,'{"type":"phone"}'::jsonb,false) RETURNING id`;
  inactiveEventTypeId = off!.id;
  const [redir] = await tdb.sql<{ id: string }[]>`INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,granularity,location,redirect_url)
    VALUES ('redir',${hostId},'Redir','ONE_ON_ONE',30,30,'{"type":"phone"}'::jsonb,'https://example.com/thanks') RETURNING id`;
  redirectEventTypeId = redir!.id;
}, 120_000);
afterAll(async () => { await tdb?.stop(); });

function appWithDeps() {
  return buildApp({
    config: loadConfig({}),
    deps: {
      getAvailability: async () => { throw new Error("unused in this test"); },
      createBooking: async () => { throw new Error("unused in this test"); },
      rescheduleBooking: async () => { throw new Error("unused in this test"); },
      cancelBooking: async () => { throw new Error("unused in this test"); },
      getPublicEventType: (id) => getPublicEventType(db, id),
      getPublicEventTypeBySlug: (userSlug, eventSlug) => getPublicEventTypeBySlug(db, userSlug, eventSlug),
      recordPageView: (id) => recordPageView(db, id),
      getPublicPoll: async () => null,
      castBallot: async () => { throw new Error("unused in this test"); },
      getPublicRoutingForm: async () => null,
      evaluateRoutingForm: async () => null,
    },
  });
}

describe("GET /v1/event-types/:id", () => {
  it("returns the public shape for an active event type without leaking host fields", async () => {
    const app = await appWithDeps();
    const res = await app.inject({ method: "GET", url: `/v1/event-types/${eventTypeId}` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({
      id: eventTypeId,
      slug: "intro",
      title: "Intro",
      description: "A quick intro call",
      durationMinutes: 30,
      questions,
    });
    expect(body.redirectUrl).toBeNull();
    expect(body.location).toEqual({ type: "phone" });
    expect(body).not.toHaveProperty("ownerId");
    expect(JSON.stringify(body)).not.toContain("+15555550123");
    await app.close();
  });

  it("includes redirectUrl when set", async () => {
    const app = await appWithDeps();
    const res = await app.inject({ method: "GET", url: `/v1/event-types/${redirectEventTypeId}` });
    expect(res.statusCode).toBe(200);
    expect(res.json().redirectUrl).toBe("https://example.com/thanks");
    await app.close();
  });

  it("returns 404 for an unknown uuid", async () => {
    const app = await appWithDeps();
    const res = await app.inject({ method: "GET", url: "/v1/event-types/00000000-0000-4000-8000-000000000000" });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "not_found" });
    await app.close();
  });

  it("returns 404 for a non-uuid id", async () => {
    const app = await appWithDeps();
    const res = await app.inject({ method: "GET", url: "/v1/event-types/not-a-uuid" });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "not_found" });
    await app.close();
  });

  it("returns 404 for an inactive event type", async () => {
    const app = await appWithDeps();
    const res = await app.inject({ method: "GET", url: `/v1/event-types/${inactiveEventTypeId}` });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "not_found" });
    await app.close();
  });
});

describe("GET /v1/event-types/by-slug/:userSlug/:eventSlug", () => {
  it("returns the public shape (incl. id, questions, redirectUrl) without leaking host fields", async () => {
    const app = await appWithDeps();
    const res = await app.inject({ method: "GET", url: "/v1/event-types/by-slug/h/intro" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({
      id: eventTypeId,
      slug: "intro",
      title: "Intro",
      description: "A quick intro call",
      durationMinutes: 30,
      questions,
    });
    expect(body.redirectUrl).toBeNull();
    expect(body.location).toEqual({ type: "phone" });
    expect(body).not.toHaveProperty("ownerId");
    expect(JSON.stringify(body)).not.toContain("+15555550123");
    await app.close();
  });

  it("includes redirectUrl when set", async () => {
    const app = await appWithDeps();
    const res = await app.inject({ method: "GET", url: "/v1/event-types/by-slug/h/redir" });
    expect(res.statusCode).toBe(200);
    expect(res.json().redirectUrl).toBe("https://example.com/thanks");
    await app.close();
  });

  it("returns 404 for an unknown user slug", async () => {
    const app = await appWithDeps();
    const res = await app.inject({ method: "GET", url: "/v1/event-types/by-slug/nobody/intro" });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "not_found" });
    await app.close();
  });

  it("returns 404 for an unknown event slug under a known user", async () => {
    const app = await appWithDeps();
    const res = await app.inject({ method: "GET", url: "/v1/event-types/by-slug/h/nope" });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "not_found" });
    await app.close();
  });

  it("returns 404 for an inactive event type", async () => {
    const app = await appWithDeps();
    const res = await app.inject({ method: "GET", url: "/v1/event-types/by-slug/h/retired" });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "not_found" });
    await app.close();
  });
});

describe("POST /v1/event-types/:id/views (page-view beacon)", () => {
  it("records a view for an active event type and returns 204 with no body", async () => {
    const app = await appWithDeps();
    const res = await app.inject({ method: "POST", url: `/v1/event-types/${eventTypeId}/views` });
    expect(res.statusCode).toBe(204);
    expect(res.body).toBe("");
    const rows = await tdb.sql`SELECT * FROM page_views WHERE event_type_id = ${eventTypeId}`;
    expect(rows).toHaveLength(1);
    await app.close();
  });

  it("returns 404 for unknown, non-uuid, and inactive event types without writing rows", async () => {
    const app = await appWithDeps();
    for (const url of [
      "/v1/event-types/00000000-0000-4000-8000-000000000000/views",
      "/v1/event-types/not-a-uuid/views",
      `/v1/event-types/${inactiveEventTypeId}/views`,
    ]) {
      const res = await app.inject({ method: "POST", url });
      expect(res.statusCode).toBe(404);
    }
    const rows = await tdb.sql`SELECT * FROM page_views WHERE event_type_id = ${inactiveEventTypeId}`;
    expect(rows).toHaveLength(0);
    await app.close();
  });
});
