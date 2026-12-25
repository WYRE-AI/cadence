import { randomUUID } from "node:crypto";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestDb, type TestDb } from "./helpers/pg.js";
import { makeDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { signSession } from "../src/auth/session.js";
import { createEventType } from "../src/services/admin.js";
import {
  getPublicRoutingForm,
  evaluateRoutingForm,
} from "../src/services/routing.js";

let tdb: TestDb;
let db: Db;
let ownerId: string;
let activeEtId: string;
let activeEtSlug: string;
const secret = "s".repeat(48);

const et = {
  title: "Intro Call", policy: "ONE_ON_ONE" as const,
  durationMinutes: 30, bufferBefore: 0, bufferAfter: 0, minNotice: 0, granularity: 30,
  capacity: null, location: { type: "phone" as const }, questions: [], maxPerDay: null, redirectUrl: null,
  workflows: [],
};

const sizeQ = { id: "size", label: "Team size?", type: "select" as const, required: true, options: ["1-10", "11-50"] };

beforeAll(async () => {
  tdb = await startTestDb();
  db = makeDb(tdb.url).db;
  const [owner] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,timezone,slug) VALUES ('o1','h@example.com','H','UTC','host') RETURNING id`;
  ownerId = owner!.id;
  const active = await createEventType(db, ownerId, { ...et, slug: "enterprise", title: "Enterprise Demo" });
  activeEtId = active.id; activeEtSlug = active.slug;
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
      getPublicEventType: async () => null,
      getPublicEventTypeBySlug: async () => null,
      recordPageView: async () => false,
      getPublicPoll: async () => null,
      castBallot: async () => { throw new Error("unused in this test"); },
      getPublicRoutingForm: (userSlug, formSlug) => getPublicRoutingForm(db, userSlug, formSlug),
      evaluateRoutingForm: (userSlug, formSlug, answers) => evaluateRoutingForm(db, userSlug, formSlug, answers),
    },
    adminDeps: {
      db,
      sessionSecret: secret,
      createBooking: async () => { throw new Error("createBooking unused in this test"); },
    },
  });
}

async function sessionCookie(uid = ownerId) {
  return `cadence_session=${await signSession({ userId: uid }, secret)}`;
}

const formBody = (overrides: Record<string, unknown> = {}) => ({
  slug: "lead-router",
  title: "Lead Router",
  questions: [sizeQ],
  rules: [
    { id: "r1", conditions: [{ questionId: "size", equals: "11-50" }], destination: { eventTypeId: activeEtId } },
  ],
  fallback: { message: "Not a fit" },
  ...overrides,
});

describe("admin routing-form routes require auth", () => {
  it("401s on every admin routing-form endpoint without a session", async () => {
    const a = await appWithDeps();
    const someId = randomUUID();
    const attempts = [
      a.inject({ method: "GET", url: "/v1/admin/routing-forms" }),
      a.inject({ method: "POST", url: "/v1/admin/routing-forms", payload: formBody() }),
      a.inject({ method: "GET", url: `/v1/admin/routing-forms/${someId}` }),
      a.inject({ method: "PUT", url: `/v1/admin/routing-forms/${someId}`, payload: formBody() }),
    ];
    for (const res of await Promise.all(attempts)) expect(res.statusCode).toBe(401);
    await a.close();
  });
});

describe("admin routing-form CRUD over HTTP", () => {
  it("creates, lists, gets, and updates an owner-scoped form", async () => {
    const a = await appWithDeps();
    const cookie = await sessionCookie();

    const created = await a.inject({ method: "POST", url: "/v1/admin/routing-forms", headers: { cookie }, payload: formBody({ slug: "crud" }) });
    expect(created.statusCode).toBe(201);
    const id = created.json().id as string;
    expect(id).toBeTruthy();
    expect(created.json().ownerId).toBe(ownerId);

    const list = await a.inject({ method: "GET", url: "/v1/admin/routing-forms", headers: { cookie } });
    expect(list.statusCode).toBe(200);
    expect((list.json().routingForms as { slug: string }[]).map((f) => f.slug)).toContain("crud");

    const got = await a.inject({ method: "GET", url: `/v1/admin/routing-forms/${id}`, headers: { cookie } });
    expect(got.statusCode).toBe(200);
    expect(got.json().title).toBe("Lead Router");

    const updated = await a.inject({ method: "PUT", url: `/v1/admin/routing-forms/${id}`, headers: { cookie }, payload: formBody({ slug: "crud", title: "Renamed" }) });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().title).toBe("Renamed");
    await a.close();
  });

  it("returns 409 slug_taken on a duplicate owner+slug", async () => {
    const a = await appWithDeps();
    const cookie = await sessionCookie();
    const first = await a.inject({ method: "POST", url: "/v1/admin/routing-forms", headers: { cookie }, payload: formBody({ slug: "dup" }) });
    expect(first.statusCode).toBe(201);
    const second = await a.inject({ method: "POST", url: "/v1/admin/routing-forms", headers: { cookie }, payload: formBody({ slug: "dup" }) });
    expect(second.statusCode).toBe(409);
    expect(second.json()).toEqual({ error: "slug_taken" });
    await a.close();
  });

  it("returns 400 for an invalid create payload", async () => {
    const a = await appWithDeps();
    const cookie = await sessionCookie();
    const res = await a.inject({ method: "POST", url: "/v1/admin/routing-forms", headers: { cookie }, payload: { slug: "Bad Slug", title: "" } });
    expect(res.statusCode).toBe(400);
    await a.close();
  });

  it("404s get/put for a non-owned form and a non-uuid id", async () => {
    const a = await appWithDeps();
    const cookie = await sessionCookie();
    const created = await a.inject({ method: "POST", url: "/v1/admin/routing-forms", headers: { cookie }, payload: formBody({ slug: "mine" }) });
    const id = created.json().id as string;

    const [other] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,timezone,slug) VALUES ('o2','x@example.com','X','UTC','other') RETURNING id`;
    const otherCookie = await sessionCookie(other!.id);
    const foreignGet = await a.inject({ method: "GET", url: `/v1/admin/routing-forms/${id}`, headers: { cookie: otherCookie } });
    expect(foreignGet.statusCode).toBe(404);
    const foreignPut = await a.inject({ method: "PUT", url: `/v1/admin/routing-forms/${id}`, headers: { cookie: otherCookie }, payload: formBody({ slug: "mine" }) });
    expect(foreignPut.statusCode).toBe(404);

    const badId = await a.inject({ method: "GET", url: "/v1/admin/routing-forms/not-a-uuid", headers: { cookie } });
    expect(badId.statusCode).toBe(404);
    await a.close();
  });
});

describe("GET /v1/routing-forms/by-slug/:userSlug/:formSlug (public)", () => {
  it("returns the public shape and NEVER leaks rules or fallback", async () => {
    const a = await appWithDeps();
    const cookie = await sessionCookie();
    // The rule condition value is a sentinel that is NOT one of the question's
    // options, so finding it in the public body would prove a rule leak.
    await a.inject({ method: "POST", url: "/v1/admin/routing-forms", headers: { cookie }, payload: formBody({
      slug: "public-view",
      rules: [{ id: "r1", conditions: [{ questionId: "size", equals: "RULE-ONLY-SENTINEL" }], destination: { eventTypeId: activeEtId } }],
    }) });

    const res = await a.inject({ method: "GET", url: "/v1/routing-forms/by-slug/host/public-view" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(Object.keys(body).sort()).toEqual(["id", "questions", "slug", "title"]);
    expect(body).toMatchObject({ slug: "public-view", title: "Lead Router", questions: [sizeQ] });

    const raw = JSON.stringify(body);
    expect(body).not.toHaveProperty("rules");
    expect(body).not.toHaveProperty("fallback");
    expect(body).not.toHaveProperty("ownerId");
    expect(raw).not.toContain("Not a fit");          // fallback message must never appear
    expect(raw).not.toContain(activeEtId);           // destination event-type id must never appear
    expect(raw).not.toContain("RULE-ONLY-SENTINEL"); // rule condition value must never appear
    await a.close();
  });

  it("404s for an unknown user or form slug", async () => {
    const a = await appWithDeps();
    for (const url of ["/v1/routing-forms/by-slug/nobody/public-view", "/v1/routing-forms/by-slug/host/no-such-form"]) {
      const res = await a.inject({ method: "GET", url });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: "not_found" });
    }
    await a.close();
  });
});

describe("POST /v1/routing-forms/by-slug/:userSlug/:formSlug/evaluate (public)", () => {
  it("evaluates a matching rule to an event-type result without leaking rules", async () => {
    const a = await appWithDeps();
    const cookie = await sessionCookie();
    await a.inject({ method: "POST", url: "/v1/admin/routing-forms", headers: { cookie }, payload: formBody({ slug: "eval" }) });

    const res = await a.inject({
      method: "POST", url: "/v1/routing-forms/by-slug/host/eval/evaluate",
      payload: { answers: [{ questionId: "size", answer: "11-50" }] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ kind: "event-type", eventTypeId: activeEtId, slug: activeEtSlug });
    await a.close();
  });

  it("falls back to the message result when no rule matches", async () => {
    const a = await appWithDeps();
    const cookie = await sessionCookie();
    await a.inject({ method: "POST", url: "/v1/admin/routing-forms", headers: { cookie }, payload: formBody({ slug: "eval-miss" }) });

    const res = await a.inject({
      method: "POST", url: "/v1/routing-forms/by-slug/host/eval-miss/evaluate",
      payload: { answers: [{ questionId: "size", answer: "1-10" }] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ kind: "message", text: "Not a fit" });
    await a.close();
  });

  it("404s evaluating an unknown form", async () => {
    const a = await appWithDeps();
    const res = await a.inject({
      method: "POST", url: "/v1/routing-forms/by-slug/host/ghost/evaluate",
      payload: { answers: [] },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "not_found" });
    await a.close();
  });

  it("400s on a malformed evaluate body", async () => {
    const a = await appWithDeps();
    const res = await a.inject({
      method: "POST", url: "/v1/routing-forms/by-slug/host/eval/evaluate",
      payload: { answers: [{ questionId: "", answer: 5 }] },
    });
    expect(res.statusCode).toBe(400);
    await a.close();
  });
});
