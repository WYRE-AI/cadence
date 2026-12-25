import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestDb, type TestDb } from "./helpers/pg.js";
import { makeDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { signSession } from "../src/auth/session.js";

let tdb: TestDb; let db: Db; let userId: string;
const secret = "s".repeat(48);

beforeAll(async () => {
  tdb = await startTestDb(); db = makeDb(tdb.url).db;
  const [u] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,slug) VALUES ('o1','h@example.com','H','h') RETURNING id`;
  userId = u!.id;
}, 120_000);
afterAll(async () => { await tdb?.stop(); });

function app() {
  return buildApp({ config: loadConfig({}), adminDeps: { db, sessionSecret: secret, createBooking: async () => { throw new Error("unused in this test"); } } });
}
async function sessionCookie() {
  return `cadence_session=${await signSession({ userId }, secret)}`;
}

const etBody = { slug: "intro", title: "Intro", policy: "ONE_ON_ONE", durationMinutes: 30, location: { type: "phone" } };

describe("admin routes", () => {
  it("401 without a session", async () => {
    const a = await app();
    const res = await a.inject({ method: "GET", url: "/v1/admin/event-types" });
    expect(res.statusCode).toBe(401);
    await a.close();
  });

  it("creates, lists, updates an event type with a session", async () => {
    const a = await app();
    const cookie = await sessionCookie();
    const create = await a.inject({ method: "POST", url: "/v1/admin/event-types", headers: { cookie }, payload: etBody });
    expect(create.statusCode).toBe(201);
    const id = create.json().id;

    const list = await a.inject({ method: "GET", url: "/v1/admin/event-types", headers: { cookie } });
    expect(list.json().eventTypes.map((e: { slug: string }) => e.slug)).toContain("intro");

    const upd = await a.inject({ method: "PUT", url: `/v1/admin/event-types/${id}`, headers: { cookie }, payload: { ...etBody, title: "Intro v2", durationMinutes: 45 } });
    expect(upd.statusCode).toBe(200);
    expect(upd.json().title).toBe("Intro v2");
    await a.close();
  });

  it("400 on invalid event-type payload", async () => {
    const a = await app();
    const res = await a.inject({ method: "POST", url: "/v1/admin/event-types", headers: { cookie: await sessionCookie() }, payload: { slug: "BAD SLUG", title: "" } });
    expect(res.statusCode).toBe(400);
    await a.close();
  });

  it("404 when updating an event type owned by another user (no IDOR)", async () => {
    const { createEventType } = await import("../src/services/admin.js");
    const [other] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,slug) VALUES ('o-idor','other@example.com','Other','other') RETURNING id`;
    const theirs = await createEventType(db, other!.id, { slug: "theirs", title: "Theirs", policy: "ONE_ON_ONE", durationMinutes: 30, bufferBefore: 0, bufferAfter: 0, minNotice: 0, granularity: 30, capacity: null, location: { type: "phone" } });
    const a = await app();
    const res = await a.inject({
      method: "PUT",
      url: `/v1/admin/event-types/${theirs.id}`,
      headers: { cookie: await sessionCookie() }, // first user's session
      payload: { ...etBody, title: "hacked" },
    });
    expect(res.statusCode).toBe(404);
    await a.close();
  });

  it("400 when creating a GROUP event type without capacity", async () => {
    const a = await app();
    const res = await a.inject({ method: "POST", url: "/v1/admin/event-types", headers: { cookie: await sessionCookie() }, payload: { ...etBody, slug: "grp", policy: "GROUP", capacity: null } });
    expect(res.statusCode).toBe(400);
    await a.close();
  });

  it("409 slug_taken when creating a second event type with the same slug; different slug is fine", async () => {
    const a = await app();
    const cookie = await sessionCookie();
    const first = await a.inject({ method: "POST", url: "/v1/admin/event-types", headers: { cookie }, payload: { ...etBody, slug: "dup" } });
    expect(first.statusCode).toBe(201);

    const second = await a.inject({ method: "POST", url: "/v1/admin/event-types", headers: { cookie }, payload: { ...etBody, slug: "dup", title: "Dup again" } });
    expect(second.statusCode).toBe(409);
    expect(second.json()).toEqual({ error: "slug_taken" });

    const different = await a.inject({ method: "POST", url: "/v1/admin/event-types", headers: { cookie }, payload: { ...etBody, slug: "dup-2" } });
    expect(different.statusCode).toBe(201);
    await a.close();
  });

  it("409 slug_taken when updating an event type to an already-taken slug", async () => {
    const a = await app();
    const cookie = await sessionCookie();
    const target = await a.inject({ method: "POST", url: "/v1/admin/event-types", headers: { cookie }, payload: { ...etBody, slug: "upd-a" } });
    expect(target.statusCode).toBe(201);
    const other = await a.inject({ method: "POST", url: "/v1/admin/event-types", headers: { cookie }, payload: { ...etBody, slug: "upd-b" } });
    expect(other.statusCode).toBe(201);

    const res = await a.inject({ method: "PUT", url: `/v1/admin/event-types/${target.json().id}`, headers: { cookie }, payload: { ...etBody, slug: "upd-b" } });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: "slug_taken" });
    await a.close();
  });

  it("attaches, exposes and removes extra hosts on round-robin event types", async () => {
    await tdb.sql`INSERT INTO users (entra_oid,email,name,slug) VALUES ('o-bob','bob@example.com','Bob','bob') ON CONFLICT DO NOTHING`;
    const a = await app();
    const cookie = await sessionCookie();
    const create = await a.inject({ method: "POST", url: "/v1/admin/event-types", headers: { cookie }, payload: { ...etBody, slug: "rr-demo", policy: "ROUND_ROBIN", hostSlugs: ["bob"] } });
    expect(create.statusCode).toBe(201);
    expect(create.json().hostSlugs).toEqual(["bob", "h"]);

    const list = await a.inject({ method: "GET", url: "/v1/admin/event-types", headers: { cookie } });
    const listed = list.json().eventTypes.find((e: { slug: string }) => e.slug === "rr-demo");
    expect(listed.hostSlugs).toEqual(["bob", "h"]);

    const upd = await a.inject({ method: "PUT", url: `/v1/admin/event-types/${create.json().id}`, headers: { cookie }, payload: { ...etBody, slug: "rr-demo", policy: "ROUND_ROBIN", hostSlugs: [] } });
    expect(upd.statusCode).toBe(200);
    expect(upd.json().hostSlugs).toEqual(["h"]); // owner is never removable
    await a.close();
  });

  it("400 unknown_host_slugs listing the slugs that don't exist", async () => {
    const a = await app();
    const res = await a.inject({ method: "POST", url: "/v1/admin/event-types", headers: { cookie: await sessionCookie() }, payload: { ...etBody, slug: "rr-ghost", policy: "ROUND_ROBIN", hostSlugs: ["ghost"] } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "unknown_host_slugs", slugs: ["ghost"] });
    await a.close();
  });

  it("400 when a ONE_ON_ONE event type carries extra hosts", async () => {
    const a = await app();
    const res = await a.inject({ method: "POST", url: "/v1/admin/event-types", headers: { cookie: await sessionCookie() }, payload: { ...etBody, slug: "solo", hostSlugs: ["bob"] } });
    expect(res.statusCode).toBe(400);
    await a.close();
  });

  it("lists staff users for the hosts picker; 401 without a session", async () => {
    const a = await app();
    const anon = await a.inject({ method: "GET", url: "/v1/admin/users" });
    expect(anon.statusCode).toBe(401);

    const res = await a.inject({ method: "GET", url: "/v1/admin/users", headers: { cookie: await sessionCookie() } });
    expect(res.statusCode).toBe(200);
    const me = res.json().users.find((u: { slug: string }) => u.slug === "h");
    expect(me).toEqual({ id: userId, slug: "h", displayName: "H" });
    await a.close();
  });

  it("gets and puts availability", async () => {
    const a = await app();
    const cookie = await sessionCookie();
    const put = await a.inject({ method: "PUT", url: "/v1/admin/availability", headers: { cookie }, payload: { timezone: "UTC", weekly: [{ weekday: 1, startLocal: "09:00", endLocal: "17:00" }], overrides: [] } });
    expect(put.statusCode).toBe(204);
    const get = await a.inject({ method: "GET", url: "/v1/admin/availability", headers: { cookie } });
    expect(get.json().availability.timezone).toBe("UTC");
    await a.close();
  });
});
