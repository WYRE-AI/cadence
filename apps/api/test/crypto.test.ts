import { describe, it, expect } from "vitest";
import { encryptToken, decryptToken } from "../src/crypto.js";

const key = Buffer.alloc(32, 7).toString("base64"); // deterministic 32-byte key

describe("token crypto", () => {
  it("round-trips a secret", () => {
    const ct = encryptToken("super-secret-refresh-token", key);
    expect(ct).not.toContain("super-secret");
    expect(decryptToken(ct, key)).toBe("super-secret-refresh-token");
  });

  it("produces different ciphertext each time (random IV)", () => {
    expect(encryptToken("x", key)).not.toBe(encryptToken("x", key));
  });

  it("rejects tampered ciphertext", () => {
    const ct = encryptToken("x", key);
    const tampered = ct.slice(0, -2) + (ct.endsWith("AA") ? "BB" : "AA");
    expect(() => decryptToken(tampered, key)).toThrow();
  });
});
