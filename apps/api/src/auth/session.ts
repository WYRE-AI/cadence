import { SignJWT, jwtVerify } from "jose";

export interface Session {
  userId: string;
}

function key(secret: string): Uint8Array {
  return new TextEncoder().encode(secret);
}

export async function signSession(session: Session, secret: string): Promise<string> {
  return new SignJWT({ userId: session.userId })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("12h")
    .sign(key(secret));
}

export async function readSession(token: string, secret: string): Promise<Session> {
  const { payload } = await jwtVerify(token, key(secret));
  const userId = payload.userId as string | undefined;
  if (!userId) throw new Error("session missing userId");
  return { userId };
}
