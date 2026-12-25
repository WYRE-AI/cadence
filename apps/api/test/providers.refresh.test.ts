import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { startTestDb, type TestDb } from "./helpers/pg.js";
import { makeDb, type Db } from "../src/db.js";
import { encryptToken, decryptToken } from "../src/crypto.js";
import { makeProviderResolver } from "../src/providers.js";

const KEY = Buffer.alloc(32, 9).toString("base64");
let tdb: TestDb; let db: Db; let userId: string;

beforeAll(async () => {
  tdb = await startTestDb(); db = makeDb(tdb.url).db;
  const [u] = await tdb.sql<{ id: string }[]>`INSERT INTO users (entra_oid,email,name,slug) VALUES ('o1','h@example.com','H','h') RETURNING id`;
  userId = u!.id;
}, 120_000);
afterAll(async () => { await tdb?.stop(); });

async function seedToken(env: object) {
  await tdb.sql`DELETE FROM calendar_accounts WHERE user_id = ${userId}`;
  await tdb.sql`INSERT INTO calendar_accounts (user_id, provider, external_id, tokens_encrypted)
                VALUES (${userId}, 'm365', 'h@example.com', ${encryptToken(JSON.stringify(env), KEY)})`;
}

describe("makeProviderResolver token refresh", () => {
  it("uses the stored access token when not near expiry (no refresh call)", async () => {
    await seedToken({ accessToken: "fresh", refreshToken: "rt", expiresAt: Date.now() + 3600_000 });
    const refresh = vi.fn();
    const resolve = makeProviderResolver(db, KEY, refresh);
    const { accessToken } = await resolve(userId);
    expect(accessToken).toBe("fresh");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("refreshes and re-persists when the token is expired", async () => {
    await seedToken({ accessToken: "stale", refreshToken: "rt-old", expiresAt: Date.now() - 1000 });
    const refresh = vi.fn(async () => ({ idToken: "", accessToken: "new-access", refreshToken: "rt-new", expiresIn: 3600 }));
    const resolve = makeProviderResolver(db, KEY, refresh);
    const { accessToken } = await resolve(userId);
    expect(accessToken).toBe("new-access");
    expect(refresh).toHaveBeenCalledWith("rt-old");
    const row = await tdb.sql<{ tokens_encrypted: string }[]>`SELECT tokens_encrypted FROM calendar_accounts WHERE user_id = ${userId}`;
    const env = JSON.parse(decryptToken(row[0]!.tokens_encrypted, KEY)) as { accessToken: string; refreshToken: string; expiresAt: number };
    expect(env.accessToken).toBe("new-access");
    expect(env.refreshToken).toBe("rt-new");
    expect(env.expiresAt).toBeGreaterThan(Date.now());
  });
});
