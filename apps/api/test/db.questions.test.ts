import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestDb, type TestDb } from "./helpers/pg.js";

let db: TestDb;
beforeAll(async () => { db = await startTestDb(); }, 120_000);
afterAll(async () => { await db?.stop(); });

type Question = { id: string; label: string; type: string; required: boolean };

describe("event_types.questions", () => {
  it("defaults to [] and round-trips a questions array", async () => {
    const [u] = await db.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,slug) VALUES ('q1','q@example.com','Q','q') RETURNING id`;
    const [et1] = await db.sql<{ questions: Question[] }[]>`
      INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,location)
      VALUES ('intro',${u!.id},'Intro','ONE_ON_ONE',30,'{"type":"teams"}'::jsonb)
      RETURNING questions`;
    expect(et1!.questions).toEqual([]);
    const questions: Question[] = [{ id: "q1", label: "Company?", type: "text", required: true }];
    const [et2] = await db.sql<{ questions: Question[] }[]>`
      INSERT INTO event_types (slug,owner_id,title,policy,duration_minutes,location,questions)
      VALUES ('intro2',${u!.id},'Intro 2','ONE_ON_ONE',30,'{"type":"teams"}'::jsonb, ${db.sql.json(questions)})
      RETURNING questions`;
    expect(et2!.questions).toEqual(questions);
  });
});
