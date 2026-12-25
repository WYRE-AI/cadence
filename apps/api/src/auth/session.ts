import { SignJWT, jwtVerify } from "jose";
import type { AuthProviderId } from "@cadence/shared";

export interface Session {
  userId: string;
  /** Which IdP minted this session — used for Cloudflare Access logout URL. */
  authProvider?: AuthProviderId;
}

function key(secret: string): Uint8Array {
  return new TextEncoder().encode(secret);
}

export async function signSession(session: Session, secret: string): Promise<string> {
  const claims: Record<string, unknown> = { userId: session.userId };
  if (session.authProvider) claims.authProvider = session.authProvider;
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("12h")
    .sign(key(secret));
}

export async function readSession(token: string, secret: string): Promise<Session> {
  const { payload } = await jwtVerify(token, key(secret));
  const userId = payload.userId as string | undefined;
  if (!userId) throw new Error("session missing userId");
  const authProvider = payload.authProvider as AuthProviderId | undefined;
  return { userId, authProvider };
}
