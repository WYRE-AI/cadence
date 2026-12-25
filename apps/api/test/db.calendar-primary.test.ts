import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestDb, type TestDb } from "./helpers/pg.js";

let db: TestDb;
beforeAll(async () => { db = await startTestDb(); }, 120_000);
afterAll(async () => { await db?.stop(); });

const mkUser = async (n: string) => {
  const [u] = await db.sql<{ id: string }[]>`
    INSERT INTO users (entra_oid, email, name, slug)
    VALUES (${`oid-${n}`}, ${`${n}@example.com`}, ${n}, ${n}) RETURNING id`;
  return u!.id;
};

const mkAccount = async (
  userId: string,
  provider: string,
  isPrimary: boolean,
) => db.sql`
  INSERT INTO calendar_accounts (user_id, provider, external_id, tokens_encrypted, is_primary)
  VALUES (${userId}, ${provider}, ${`ext-${provider}`}, 'enc', ${isPrimary})`;

describe("calendar_accounts.is_primary (migration 0012)", () => {
  it("round-trips is_primary and defaults to false", async () => {
    const userId = await mkUser("rt");
    await mkAccount(userId, "m365", true);
    await mkAccount(userId, "google", false);
    const rows = await db.sql<{ provider: string; is_primary: boolean }[]>`
      SELECT provider, is_primary FROM calendar_accounts
      WHERE user_id = ${userId} ORDER BY provider`;
    expect(rows).toEqual([
      { provider: "google", is_primary: false },
      { provider: "m365", is_primary: true },
    ]);
  });

  it("rejects two primaries for the same user (partial unique index)", async () => {
    const userId = await mkUser("dup");
    await mkAccount(userId, "m365", true);
    await expect(mkAccount(userId, "google", true)).rejects.toThrow(
      /calendar_accounts_one_primary|unique/i,
    );
  });

  it("allows a primary for each of two different users", async () => {
    const a = await mkUser("ua");
    const b = await mkUser("ub");
    await mkAccount(a, "m365", true);
    await expect(mkAccount(b, "m365", true)).resolves.toBeDefined();
  });
});
