/**
 * Cloudflare Access (Zero Trust) JWT verification for staff sign-in.
 *
 * NEVER trusts Cf-Access-Authenticated-User-Email or any plain header.
 * Only a verified Cf-Access-Jwt-Assertion (or CF_Authorization cookie) JWT
 * can establish identity.
 */
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { FastifyRequest } from "fastify";
import { parseDomainAllowlist } from "./google-workspace.js";

export interface CloudflareAccessClaims {
  sub: string;
  email: string;
  name: string;
}

export class CloudflareTeamDomainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CloudflareTeamDomainError";
  }
}

/**
 * Normalize and strictly validate CF_ACCESS_TEAM_DOMAIN.
 * Accepts `acme.cloudflareaccess.com` or `https://acme.cloudflareaccess.com`.
 * Rejects non-https, paths, query/hash, credentials, and malformed hosts (SSRF-safe).
 */
export function normalizeCloudflareTeamDomain(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) throw new CloudflareTeamDomainError("CF_ACCESS_TEAM_DOMAIN is empty");

  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new CloudflareTeamDomainError("CF_ACCESS_TEAM_DOMAIN is not a valid URL/host");
  }

  if (url.protocol !== "https:") {
    throw new CloudflareTeamDomainError("CF_ACCESS_TEAM_DOMAIN must use https");
  }
  if (url.username || url.password) {
    throw new CloudflareTeamDomainError("CF_ACCESS_TEAM_DOMAIN must not include credentials");
  }
  if (url.search || url.hash) {
    throw new CloudflareTeamDomainError("CF_ACCESS_TEAM_DOMAIN must not include query or hash");
  }
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (path !== "/") {
    throw new CloudflareTeamDomainError("CF_ACCESS_TEAM_DOMAIN must not include a path");
  }

  const host = url.hostname.toLowerCase();
  // Reject IP literals and empty hosts — team domains are hostnames.
  if (!host || /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":")) {
    throw new CloudflareTeamDomainError("CF_ACCESS_TEAM_DOMAIN must be a hostname");
  }
  if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(host) || host.includes("..")) {
    throw new CloudflareTeamDomainError("CF_ACCESS_TEAM_DOMAIN hostname is invalid");
  }

  return `https://${host}`;
}

export function cloudflareJwksUrl(teamDomainHttps: string): string {
  return `${teamDomainHttps}/cdn-cgi/access/certs`;
}

export function cloudflareLogoutUrl(teamDomainHttps: string): string {
  return `${teamDomainHttps}/cdn-cgi/access/logout`;
}

/** Extract the Access JWT from the assertion header, falling back to CF_Authorization cookie. */
export function extractCloudflareJwt(
  headers: Record<string, string | string[] | undefined>,
  cookies?: Record<string, string | undefined>,
): string | null {
  const rawHeader = headers["cf-access-jwt-assertion"];
  const fromHeader = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  if (fromHeader && fromHeader.trim()) return fromHeader.trim();

  const fromCookie = cookies?.CF_Authorization;
  if (fromCookie && fromCookie.trim()) return fromCookie.trim();

  return null;
}

export interface CloudflareVerifierOptions {
  teamDomain: string; // normalized https://host
  aud: string;
  allowedDomains?: string[];
  /** Injectable JWKS for tests; defaults to Cloudflare Access certs endpoint. */
  jwks?: JWTVerifyGetKey;
}

/**
 * Cached JWKS (TTL + refresh on unknown kid) via jose createRemoteJWKSet.
 * Points at `https://<team>/cdn-cgi/access/certs`.
 */
export function makeCloudflareJwks(teamDomainHttps: string): JWTVerifyGetKey {
  return createRemoteJWKSet(new URL(cloudflareJwksUrl(teamDomainHttps)), {
    cooldownDuration: 30_000,
    cacheMaxAge: 600_000,
  });
}

export function makeCloudflareAccessVerifier(opts: CloudflareVerifierOptions) {
  const teamDomain = normalizeCloudflareTeamDomain(opts.teamDomain);
  const jwks = opts.jwks ?? makeCloudflareJwks(teamDomain);
  const allowed = (opts.allowedDomains ?? []).map((d) => d.toLowerCase()).filter(Boolean);
  const issuer = teamDomain;

  return async function verifyAccessJwt(token: string): Promise<CloudflareAccessClaims> {
    const { payload } = await jwtVerify(token, jwks, {
      issuer,
      audience: opts.aud,
      algorithms: ["RS256"],
    });

    // jose already checks exp / nbf / iat; also require non-empty email.
    const emailRaw = typeof payload.email === "string" ? payload.email.trim() : "";
    if (!emailRaw) throw new Error("cloudflare access jwt missing email");
    const email = emailRaw.toLowerCase();

    if (allowed.length > 0) {
      const domain = email.includes("@") ? email.split("@").pop()!.toLowerCase() : "";
      if (!domain || !allowed.includes(domain)) {
        throw new Error("cloudflare email domain not in CF_ACCESS_ALLOWED_DOMAINS");
      }
    }

    const sub = typeof payload.sub === "string" && payload.sub ? payload.sub : email;
    const name =
      (typeof payload.name === "string" && payload.name) ||
      email.split("@")[0] ||
      "User";

    return { sub, email, name };
  };
}

/** Convenience: verify Access JWT present on a Fastify request. */
export async function verifyCloudflareRequest(
  req: FastifyRequest,
  verify: (token: string) => Promise<CloudflareAccessClaims>,
): Promise<CloudflareAccessClaims> {
  const token = extractCloudflareJwt(
    req.headers as Record<string, string | string[] | undefined>,
    req.cookies as Record<string, string | undefined>,
  );
  if (!token) throw new Error("missing cloudflare access jwt");
  return verify(token);
}

export { parseDomainAllowlist };
