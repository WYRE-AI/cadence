import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestDb, type TestDb } from "./helpers/pg.js";

let db: TestDb;
beforeAll(async () => { db = await startTestDb(); }, 120_000);
afterAll(async () => { await db?.stop(); });

describe("routing_forms round-trip + defaults", () => {
  it("stores questions/rules/fallback and applies defaults", async () => {
    const [u] = await db.sql<{ id: string }[]>`
      INSERT INTO users (entra_oid,email,name,slug) VALUES ('r1','rf-owner@example.com','RF Owner','rf-owner') RETURNING id`;

    // Defaults: questions/rules '[]', fallback NULL, active true.
    const [f1] = await db.sql<{
      questions: unknown; rules: unknown; fallback: unknown; active: boolean;
    }[]>`
      INSERT INTO routing_forms (owner_id,slug,title)
      VALUES (${u!.id},'triage','Triage')
      RETURNING questions, rules, fallback, active`;
    expect(f1!.questions).toEqual([]);
    expect(f1!.rules).toEqual([]);
    expect(f1!.fallback).toBeNull();
    expect(f1!.active).toBe(true);

    // Round-trip explicit questions/rules/fallback.
    const questions = [{ id: "q1", label: "Team size?", type: "select", required: true, options: ["SMB", "Enterprise"] }];
    const rules = [{ id: "rule1", conditions: [{ questionId: "q1", equals: "Enterprise" }], destination: { url: "https://example.com/enterprise" } }];
    const fallback = { message: "We will get back to you." };
    const [f2] = await db.sql<{
      questions: unknown; rules: unknown; fallback: unknown; active: boolean;
    }[]>`
      INSERT INTO routing_forms (owner_id,slug,title,questions,rules,fallback,active)
      VALUES (
        ${u!.id},'sales','Sales',
        ${db.sql.json(questions)}, ${db.sql.json(rules)}, ${db.sql.json(fallback)}, false
      )
      RETURNING questions, rules, fallback, active`;
    expect(f2!.questions).toEqual(questions);
    expect(f2!.rules).toEqual(rules);
    expect(f2!.fallback).toEqual(fallback);
    expect(f2!.active).toBe(false);
  });
});

describe("routing_forms (owner_id, slug) uniqueness", () => {
  it("rejects duplicate slug per owner, allows same slug across owners", async () => {
    const [a] = await db.sql<{ id: string }[]>`
      INSERT INTO users (entra_oid,email,name,slug) VALUES ('r2','rf-alice@example.com','RF Alice','rf-alice') RETURNING id`;
    const [b] = await db.sql<{ id: string }[]>`
      INSERT INTO users (entra_oid,email,name,slug) VALUES ('r3','rf-bob@example.com','RF Bob','rf-bob') RETURNING id`;
    await db.sql`
      INSERT INTO routing_forms (owner_id,slug,title) VALUES (${a!.id},'intake','Intake')`;
    await expect(
      db.sql`
        INSERT INTO routing_forms (owner_id,slug,title) VALUES (${a!.id},'intake','Intake Again')`,
    ).rejects.toThrow(/routing_forms_owner_slug_uq|duplicate key/i);
    await expect(
      db.sql`
        INSERT INTO routing_forms (owner_id,slug,title) VALUES (${b!.id},'intake','Bob Intake')`,
    ).resolves.toBeDefined();
  });
});
