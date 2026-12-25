import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/** Returns "iv.tag.ciphertext" (all base64). */
export function encryptToken(plaintext: string, keyBase64: string): string {
  const key = Buffer.from(keyBase64, "base64");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv.toString("base64"), tag.toString("base64"), ct.toString("base64")].join(".");
}

export function decryptToken(envelope: string, keyBase64: string): string {
  const key = Buffer.from(keyBase64, "base64");
  const [ivB64, tagB64, ctB64] = envelope.split(".");
  if (!ivB64 || !tagB64 || !ctB64) throw new Error("malformed token envelope");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(ctB64, "base64")), decipher.final()]).toString("utf8");
}
