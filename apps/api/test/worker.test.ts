import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestDb, type TestDb } from "./helpers/pg.js";
import { FakeEmailSender } from "./helpers/fakeEmail.js";
import { makeDb, type Db } from "../src/db.js";
import { handleReminderJob, handleWorkflowJob } from "../src/worker.js";

let tdb: TestDb; let db: Db; let hostId: string; let eventTypeId: string;

// bookings_idem_uq allows one confirmed booking per (event type, slot, invitee),
// so every fixture booking gets its own invitee email.
let inviteeSeq = 0;

async function makeBooking(status: string, remindersSent: number[] = []) {
  const [b] = await tdb.sql<{ id: string }[]>`
    INSERT INTO bookings (event_type_id, start_utc, end_utc, status, invitee_name, invitee_email, invitee_timezone, host_ids, reschedule_token, cancel_token, reminders_sent)
    VALUES (${eventTypeId}, '2026-06-01T13:00:00Z','2026-06-01T13:30:00Z', ${status}, 'Dana',${`dana+${inviteeSeq++}@example.com`},'America/New_York', ${tdb.sql.json([hostId])}, ${crypto.randomUUID()}, ${crypto.randomUUID()}, ${tdb.sql.json(remindersSent)})
    RETURNING id`;
  return b!.id;
}

beforeAll(async () => {
  tdb = await startTestDb(); db = makeDb(tdb.url).db;
  const [u] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,slug) VALUES ('o1','alice@example.com','Alice','alice') RETURNING id`;
  hostId = u!.id;
  const [et] = await tdb.sql<{ id: string }[]>`INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,location) VALUES ('intro',${hostId},'Intro Call','ONE_ON_ONE',30,'{"type":"phone"}'::jsonb) RETURNING id`;
  eventTypeId = et!.id;
}, 120_000);
afterAll(async () => { await tdb?.stop(); });

describe("handleReminderJob", () => {
  it("still sends a reminder when branding refresh fails", async () => {
    const email = new FakeEmailSender();
    const id = await makeBooking("confirmed");
    await handleReminderJob(
      db,
      email,
      { bookingId: id, offsetMin: 1440 },
      "https://cadence.example.com",
      async () => {
        throw new Error("branding db down");
      },
    );
    expect(email.sent).toHaveLength(1);
  });

  it("sends a reminder for a confirmed booking and records the offset", async () => {
    const email = new FakeEmailSender();
    const id = await makeBooking("confirmed");
    await handleReminderJob(db, email, { bookingId: id, offsetMin: 1440 }, "https://cadence.example.com");
    expect(email.sent).toHaveLength(1);
    expect(email.sent[0]!.to).toMatch(/^dana\+\d+@example\.com$/); // the invitee, not the host
    expect(email.sent[0]!.subject).toMatch(/[Rr]eminder/);
    const [row] = await tdb.sql<{ reminders_sent: number[] }[]>`SELECT reminders_sent FROM bookings WHERE id = ${id}`;
    expect(row!.reminders_sent).toContain(1440);
  });

  it("does not wait on branding refresh for a cancelled booking", async () => {
    const email = new FakeEmailSender();
    const id = await makeBooking("cancelled");
    const started = Date.now();
    await handleReminderJob(
      db,
      email,
      { bookingId: id, offsetMin: 1440 },
      "https://cadence.example.com",
      () => new Promise<void>(() => {}),
    );
    expect(email.sent).toHaveLength(0);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("does not send for a cancelled booking", async () => {
    const email = new FakeEmailSender();
    const id = await makeBooking("cancelled");
    await handleReminderJob(db, email, { bookingId: id, offsetMin: 1440 }, "https://cadence.example.com");
    expect(email.sent).toHaveLength(0);
  });

  it("is idempotent: does not re-send an already-sent offset", async () => {
    const email = new FakeEmailSender();
    const id = await makeBooking("confirmed", [1440]);
    await handleReminderJob(db, email, { bookingId: id, offsetMin: 1440 }, "https://cadence.example.com");
    expect(email.sent).toHaveLength(0);
  });

  it("no-ops for a missing booking", async () => {
    const email = new FakeEmailSender();
    await handleReminderJob(db, email, { bookingId: crypto.randomUUID(), offsetMin: 1440 }, "https://cadence.example.com");
    expect(email.sent).toHaveLength(0);
  });
});

describe("handleWorkflowJob", () => {
  let wfEventTypeId: string;
  const workflows = [
    { id: "wf-prep", offsetMin: -1440, recipient: "invitee", subject: "Prep for {{eventTitle}}", body: "Hi {{inviteeName}}, see you {{startTime}}." },
    { id: "wf-host-debrief", offsetMin: 60, recipient: "host", subject: "Debrief {{inviteeName}}", body: "How did it go, {{hostName}}?" },
  ];

  async function makeWfBooking(status: string, workflowsSent: string[] = []) {
    const [b] = await tdb.sql<{ id: string }[]>`
      INSERT INTO bookings (event_type_id, start_utc, end_utc, status, invitee_name, invitee_email, invitee_timezone, host_ids, reschedule_token, cancel_token, workflows_sent)
      VALUES (${wfEventTypeId}, '2026-06-01T13:00:00Z','2026-06-01T13:30:00Z', ${status}, 'Dana',${`dana+${inviteeSeq++}@example.com`},'America/New_York', ${tdb.sql.json([hostId])}, ${crypto.randomUUID()}, ${crypto.randomUUID()}, ${tdb.sql.json(workflowsSent)})
      RETURNING id`;
    return b!.id;
  }

  beforeAll(async () => {
    const [et] = await tdb.sql<{ id: string }[]>`INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,location,workflows)
      VALUES ('wf-intro',${hostId},'Workflow Call','ONE_ON_ONE',30,'{"type":"phone"}'::jsonb,${tdb.sql.json(workflows)}) RETURNING id`;
    wfEventTypeId = et!.id;
  });

  it("sends an invitee workflow email and records the step id", async () => {
    const email = new FakeEmailSender();
    const id = await makeWfBooking("confirmed");
    await handleWorkflowJob(db, email, { kind: "workflow", bookingId: id, stepId: "wf-prep" }, "https://cadence.example.com");
    expect(email.sent).toHaveLength(1);
    expect(email.sent[0]!.to).toMatch(/^dana\+\d+@example\.com$/); // the invitee, not the host
    expect(email.sent[0]!.subject).toBe("Prep for Workflow Call");
    // startTime formatted in the invitee's tz with the same format render.ts uses
    expect(email.sent[0]!.text).toBe("Hi Dana, see you Monday, June 1, 2026 at 9:00 AM.");
    const [row] = await tdb.sql<{ workflows_sent: string[] }[]>`SELECT workflows_sent FROM bookings WHERE id = ${id}`;
    expect(row!.workflows_sent).toContain("wf-prep");
  });

  it("is idempotent: a re-run of the same step does not re-send", async () => {
    const email = new FakeEmailSender();
    const id = await makeWfBooking("confirmed");
    await handleWorkflowJob(db, email, { kind: "workflow", bookingId: id, stepId: "wf-prep" }, "https://cadence.example.com");
    await handleWorkflowJob(db, email, { kind: "workflow", bookingId: id, stepId: "wf-prep" }, "https://cadence.example.com");
    expect(email.sent).toHaveLength(1);
  });

  it("does not send for a cancelled booking", async () => {
    const email = new FakeEmailSender();
    const id = await makeWfBooking("cancelled");
    await handleWorkflowJob(db, email, { kind: "workflow", bookingId: id, stepId: "wf-prep" }, "https://cadence.example.com");
    expect(email.sent).toHaveLength(0);
  });

  it("does not send when the step was deleted after scheduling", async () => {
    const email = new FakeEmailSender();
    const id = await makeWfBooking("confirmed");
    await handleWorkflowJob(db, email, { kind: "workflow", bookingId: id, stepId: "wf-deleted" }, "https://cadence.example.com");
    expect(email.sent).toHaveLength(0);
    const [row] = await tdb.sql<{ workflows_sent: string[] }[]>`SELECT workflows_sent FROM bookings WHERE id = ${id}`;
    expect(row!.workflows_sent).toHaveLength(0);
  });

  it("sends a host-recipient step to the host's email", async () => {
    const email = new FakeEmailSender();
    const id = await makeWfBooking("confirmed");
    await handleWorkflowJob(db, email, { kind: "workflow", bookingId: id, stepId: "wf-host-debrief" }, "https://cadence.example.com");
    expect(email.sent).toHaveLength(1);
    expect(email.sent[0]!.to).toBe("alice@example.com");
    expect(email.sent[0]!.text).toBe("How did it go, Alice?");
  });
});
