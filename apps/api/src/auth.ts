import { createRemoteJWKSet, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from "jose";
import type { FastifyRequest } from "fastify";

export interface AuthContext { sub: string; payload: JWTPayload; }

export function makeJwtVerifier(opts: { issuer: string; audience: string; jwks?: JWTVerifyGetKey }) {
  const jwks = opts.jwks ?? createRemoteJWKSet(new URL(`${opts.issuer}.well-known/jwks.json`));
  return async function verify(req: FastifyRequest): Promise<AuthContext> {
    const header = req.headers.authorization;
    if (!header?.startsWith("Bearer ")) throw new Error("missing bearer token");
    const token = header.slice("Bearer ".length);
    const { payload } = await jwtVerify(token, jwks, { issuer: opts.issuer, audience: opts.audience });
    if (!payload.sub) throw new Error("token has no sub");
    return { sub: payload.sub, payload };
  };
}
