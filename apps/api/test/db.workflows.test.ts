import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestDb, type TestDb } from "./helpers/pg.js";

let db: TestDb;
beforeAll(async () => { db = await startTestDb(); }, 120_000);
afterAll(async () => { await db?.stop(); });

describe("event_types.workflows", () => {
  it("defaults to [] and round-trips an array of step objects", async () => {
    const [u] = await db.sql<{ id: string }[]>`
      INSERT INTO users (entra_oid,email,name,slug) VALUES ('w1','wf@example.com','Wf','wf') RETURNING id`;
    const [et1] = await db.sql<{ workflows: unknown }[]>`
      INSERT INTO event_types (slug, owner_id, title, policy, duration_minutes, location)
      VALUES ('intro', ${u!.id}, 'Intro', 'ONE_ON_ONE', 30, '{"type":"phone"}'::jsonb)
      RETURNING workflows`;
    expect(et1!.workflows).toEqual([]);

    const steps = [
      { id: "s1", offsetMin: -1440, recipient: "invitee", subject: "Prep {{eventTitle}}", body: "See you soon, {{inviteeName}}." },
      { id: "s2", offsetMin: 60, recipient: "host", subject: "Follow up", body: "Thanks!" },
    ];
    const [et2] = await db.sql<{ workflows: unknown }[]>`
      INSERT INTO event_types (slug, owner_id, title, policy, duration_minutes, location, workflows)
      VALUES ('intro2', ${u!.id}, 'Intro 2', 'ONE_ON_ONE', 30, '{"type":"phone"}'::jsonb, ${db.sql.json(steps)})
      RETURNING workflows`;
    expect(et2!.workflows).toEqual(steps);
  });
});

describe("bookings.workflows_sent", () => {
  it("defaults to [] and round-trips a string array", async () => {
    const [u] = await db.sql<{ id: string }[]>`
      INSERT INTO users (entra_oid,email,name,slug) VALUES ('w2','wf2@example.com','Wf2','wf2') RETURNING id`;
    const [et] = await db.sql<{ id: string }[]>`
      INSERT INTO event_types (slug, owner_id, title, policy, duration_minutes, location)
      VALUES ('demo', ${u!.id}, 'Demo', 'ONE_ON_ONE', 30, '{"type":"phone"}'::jsonb) RETURNING id`;
    const [b1] = await db.sql<{ workflows_sent: unknown }[]>`
      INSERT INTO bookings (event_type_id, start_utc, end_utc, invitee_name, invitee_email, invitee_timezone, host_ids, reschedule_token, cancel_token)
      VALUES (${et!.id}, '2026-06-01T13:00:00Z','2026-06-01T13:30:00Z','G','g@x.com','UTC', ${db.sql.json([u!.id])}, ${crypto.randomUUID()}, ${crypto.randomUUID()})
      RETURNING workflows_sent`;
    expect(b1!.workflows_sent).toEqual([]);

    const sent = ["s1", "s2"];
    const [b2] = await db.sql<{ workflows_sent: unknown }[]>`
      INSERT INTO bookings (event_type_id, start_utc, end_utc, invitee_name, invitee_email, invitee_timezone, host_ids, reschedule_token, cancel_token, workflows_sent)
      VALUES (${et!.id}, '2026-06-02T13:00:00Z','2026-06-02T13:30:00Z','G2','g2@x.com','UTC', ${db.sql.json([u!.id])}, ${crypto.randomUUID()}, ${crypto.randomUUID()}, ${db.sql.json(sent)})
      RETURNING workflows_sent`;
    expect(b2!.workflows_sent).toEqual(sent);
  });
});
