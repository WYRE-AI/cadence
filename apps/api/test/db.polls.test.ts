import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestDb, type TestDb } from "./helpers/pg.js";

let db: TestDb;
beforeAll(async () => { db = await startTestDb(); }, 120_000);
afterAll(async () => { await db?.stop(); });

async function makeEventType(suffix: string): Promise<{ userId: string; eventTypeId: string }> {
  const [u] = await db.sql<{ id: string }[]>`
    INSERT INTO users (entra_oid,email,name,slug)
    VALUES (${`poll-${suffix}`},${`poll-${suffix}@example.com`},${`Poll ${suffix}`},${`poll-${suffix}`})
    RETURNING id`;
  const [et] = await db.sql<{ id: string }[]>`
    INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,location)
    VALUES (${`poll-et-${suffix}`},${u!.id},'Poll Event','ONE_ON_ONE',30,'{"type":"teams"}'::jsonb)
    RETURNING id`;
  return { userId: u!.id, eventTypeId: et!.id };
}

describe("polls round-trip", () => {
  it("stores a poll with 2 options and votes", async () => {
    const { userId, eventTypeId } = await makeEventType("rt");
    const [poll] = await db.sql<{ id: string; title: string; status: string; winning_option_id: string | null; booking_id: string | null }[]>`
      INSERT INTO polls (event_type_id,created_by,title)
      VALUES (${eventTypeId},${userId},'Team sync')
      RETURNING id, title, status, winning_option_id, booking_id`;
    expect(poll!.title).toBe("Team sync");
    expect(poll!.winning_option_id).toBeNull();
    expect(poll!.booking_id).toBeNull();

    const [o1] = await db.sql<{ id: string }[]>`
      INSERT INTO poll_options (poll_id,start_utc,end_utc)
      VALUES (${poll!.id},'2026-07-01T10:00:00Z','2026-07-01T10:30:00Z') RETURNING id`;
    const [o2] = await db.sql<{ id: string }[]>`
      INSERT INTO poll_options (poll_id,start_utc,end_utc)
      VALUES (${poll!.id},'2026-07-02T10:00:00Z','2026-07-02T10:30:00Z') RETURNING id`;
    await db.sql`
      INSERT INTO poll_votes (poll_id,option_id,voter_name,voter_email,response)
      VALUES (${poll!.id},${o1!.id},'Ada','ada@example.com','yes'),
             (${poll!.id},${o2!.id},'Ada','ada@example.com','maybe')`;

    const options = await db.sql<{ id: string; start_utc: Date; end_utc: Date }[]>`
      SELECT id, start_utc, end_utc FROM poll_options WHERE poll_id = ${poll!.id} ORDER BY start_utc`;
    expect(options).toHaveLength(2);
    expect(options[0]!.start_utc.toISOString()).toBe("2026-07-01T10:00:00.000Z");

    const votes = await db.sql<{ voter_name: string; voter_email: string; response: string }[]>`
      SELECT voter_name, voter_email, response FROM poll_votes WHERE poll_id = ${poll!.id} ORDER BY response DESC`;
    expect(votes).toHaveLength(2);
    expect(votes[0]).toMatchObject({ voter_name: "Ada", voter_email: "ada@example.com", response: "yes" });
    expect(votes[1]!.response).toBe("maybe");
  });
});

describe("polls.status default", () => {
  it("defaults to 'open'", async () => {
    const { userId, eventTypeId } = await makeEventType("status");
    const [poll] = await db.sql<{ status: string }[]>`
      INSERT INTO polls (event_type_id,created_by,title)
      VALUES (${eventTypeId},${userId},'Status check')
      RETURNING status`;
    expect(poll!.status).toBe("open");
  });
});

describe("poll cascade delete", () => {
  it("deleting a poll removes its options and votes", async () => {
    const { userId, eventTypeId } = await makeEventType("cascade");
    const [poll] = await db.sql<{ id: string }[]>`
      INSERT INTO polls (event_type_id,created_by,title)
      VALUES (${eventTypeId},${userId},'Doomed poll') RETURNING id`;
    const [opt] = await db.sql<{ id: string }[]>`
      INSERT INTO poll_options (poll_id,start_utc,end_utc)
      VALUES (${poll!.id},'2026-07-03T10:00:00Z','2026-07-03T10:30:00Z') RETURNING id`;
    await db.sql`
      INSERT INTO poll_votes (poll_id,option_id,voter_name,voter_email,response)
      VALUES (${poll!.id},${opt!.id},'Bea','bea@example.com','yes')`;

    await db.sql`DELETE FROM polls WHERE id = ${poll!.id}`;

    const options = await db.sql`SELECT id FROM poll_options WHERE poll_id = ${poll!.id}`;
    const votes = await db.sql`SELECT id FROM poll_votes WHERE poll_id = ${poll!.id}`;
    expect(options).toHaveLength(0);
    expect(votes).toHaveLength(0);
  });
});

describe("poll_votes (option_id, voter_email) uniqueness", () => {
  it("rejects a duplicate vote by the same email on the same option", async () => {
    const { userId, eventTypeId } = await makeEventType("uq");
    const [poll] = await db.sql<{ id: string }[]>`
      INSERT INTO polls (event_type_id,created_by,title)
      VALUES (${eventTypeId},${userId},'Unique poll') RETURNING id`;
    const [opt] = await db.sql<{ id: string }[]>`
      INSERT INTO poll_options (poll_id,start_utc,end_utc)
      VALUES (${poll!.id},'2026-07-04T10:00:00Z','2026-07-04T10:30:00Z') RETURNING id`;
    await db.sql`
      INSERT INTO poll_votes (poll_id,option_id,voter_name,voter_email,response)
      VALUES (${poll!.id},${opt!.id},'Cam','cam@example.com','yes')`;
    await expect(
      db.sql`
        INSERT INTO poll_votes (poll_id,option_id,voter_name,voter_email,response)
        VALUES (${poll!.id},${opt!.id},'Cam','cam@example.com','no')`,
    ).rejects.toThrow(/poll_votes_option_voter_uq|duplicate key/i);
  });
});
