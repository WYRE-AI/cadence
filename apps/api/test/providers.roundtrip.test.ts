import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startTestDb, type TestDb } from "./helpers/pg.js";
import { makeDb, type Db } from "../src/db.js";
import { encryptToken } from "../src/crypto.js";
import { makeProviderResolver } from "../src/providers.js";

const ENC_KEY = Buffer.alloc(32, 7).toString("base64");

let tdb: TestDb;
let db: Db;

beforeAll(async () => {
  tdb = await startTestDb();
  db = makeDb(tdb.url).db;
}, 120_000);

afterAll(async () => { await tdb?.stop(); });

describe("makeProviderResolver – token round-trip", () => {
  it("parses stored JSON token envelope and returns the accessToken field", async () => {
    // Replicate exactly what the callback does when storing tokens
    const payload = JSON.stringify({ refreshToken: "r", accessToken: "a" });
    const tokensEncrypted = encryptToken(payload, ENC_KEY);

    // Seed: user then calendar_accounts (raw SQL mirrors what the callback would insert)
    const [{ id: userId }] = await tdb.sql`
      INSERT INTO users (entra_oid, email, name, slug)
      VALUES ('oid-roundtrip', 'roundtrip@example.com', 'Roundtrip User', 'roundtrip')
      RETURNING id
    `;
    await tdb.sql`
      INSERT INTO calendar_accounts (user_id, provider, external_id, tokens_encrypted)
      VALUES (${userId}, 'm365', 'roundtrip@example.com', ${tokensEncrypted})
    `;

    const resolve = makeProviderResolver(db, ENC_KEY);
    const result = await resolve(userId);

    expect(result.accessToken).toBe("a");
    expect(result.externalId).toBe("roundtrip@example.com");
  });
});
