import { describe, it, expect } from "vitest";
import { signSession, readSession } from "../src/auth/session.js";

const secret = "a".repeat(48); // >= 32 bytes

describe("session", () => {
  it("round-trips a userId", async () => {
    const cookie = await signSession({ userId: "u-1" }, secret);
    expect(cookie).not.toContain("u-1");
    const session = await readSession(cookie, secret);
    expect(session.userId).toBe("u-1");
  });

  it("rejects a token signed with a different secret", async () => {
    const cookie = await signSession({ userId: "u-1" }, secret);
    await expect(readSession(cookie, "b".repeat(48))).rejects.toThrow();
  });
});
