/**
 * Google Workspace OIDC helpers for *staff sign-in*.
 *
 * Completely separate from apps/api/src/auth/google.ts (Google Calendar connect).
 * Self-hosters can enable Workspace login, Calendar connect, both, or neither.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

export interface GoogleWorkspaceClaims {
  sub: string;
  email: string;
  name: string;
  hd?: string;
}

export interface GoogleWorkspaceAuthorizeOptions {
  clientId: string;
  redirectUri: string;
  state: string;
  nonce: string;
  codeChallenge: string;
  /** Pass as `hd` when a single allowed domain is configured. */
  hd?: string;
}

const SCOPES = ["openid", "profile", "email"];

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";

const GOOGLE_ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);

export function buildGoogleWorkspaceAuthorizeUrl(o: GoogleWorkspaceAuthorizeOptions): string {
  const url = new URL(GOOGLE_AUTH_URL);
  url.searchParams.set("client_id", o.clientId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", o.redirectUri);
  url.searchParams.set("scope", SCOPES.join(" "));
  url.searchParams.set("state", o.state);
  url.searchParams.set("nonce", o.nonce);
  url.searchParams.set("code_challenge", o.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  if (o.hd) url.searchParams.set("hd", o.hd);
  return url.toString();
}

/** PKCE S256 code_challenge from a verifier (RFC 7636). */
export function pkceChallengeS256(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export function randomOAuthValue(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

/** Constant-time string compare for OAuth state/nonce (length mismatch → false). */
export function oauthTimingSafeEqual(a: string | undefined, b: string | undefined): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/** Shared Google JWKS (cached; refresh on unknown kid). */
export function makeGoogleWorkspaceJwks(): JWTVerifyGetKey {
  return createRemoteJWKSet(new URL(GOOGLE_JWKS_URL));
}

export interface GoogleWorkspaceTokenSet {
  idToken: string;
  accessToken: string;
  refreshToken?: string;
  expiresIn: number;
}

export type GoogleWorkspaceTokenExchanger = (
  code: string,
  codeVerifier: string,
) => Promise<GoogleWorkspaceTokenSet>;

export interface GoogleWorkspaceExchangerOptions {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  fetchImpl?: typeof fetch;
}

export function makeGoogleWorkspaceTokenExchanger(
  o: GoogleWorkspaceExchangerOptions,
): GoogleWorkspaceTokenExchanger {
  const doFetch = o.fetchImpl ?? fetch;
  return async (code: string, codeVerifier: string): Promise<GoogleWorkspaceTokenSet> => {
    const body = new URLSearchParams({
      client_id: o.clientId,
      client_secret: o.clientSecret,
      grant_type: "authorization_code",
      code,
      redirect_uri: o.redirectUri,
      code_verifier: codeVerifier,
    });
    const res = await doFetch(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
    });
    if (!res.ok) throw new Error(`token exchange failed: ${res.status}`);
    const json = (await res.json()) as {
      id_token: string;
      access_token: string;
      refresh_token?: string;
      expires_in: number;
    };
    return {
      idToken: json.id_token,
      accessToken: json.access_token,
      refreshToken: json.refresh_token,
      expiresIn: json.expires_in,
    };
  };
}

export interface GoogleWorkspaceVerifierOptions {
  clientId: string;
  /** Expected nonce from the authorize round-trip. */
  nonce: string;
  /** Workspace domain allowlist (lowercase). Must be non-empty — fail closed. */
  allowedDomains: string[];
  jwks?: JWTVerifyGetKey;
}

/**
 * Verify a Google ID token: signature (JWKS), iss, aud, exp, nonce, and
 * email_verified === true (fail-closed). Always requires a matching `hd`
 * claim AND matching email domain against the allowlist (rejects consumer
 * accounts that lack `hd`).
 */
export function makeGoogleWorkspaceIdTokenVerifier(opts: GoogleWorkspaceVerifierOptions) {
  const jwks = opts.jwks ?? makeGoogleWorkspaceJwks();
  const allowed = (opts.allowedDomains ?? []).map((d) => d.toLowerCase()).filter(Boolean);
  if (allowed.length === 0) {
    throw new Error("GOOGLE_AUTH_ALLOWED_DOMAINS must be a non-empty allowlist");
  }

  return async function verifyIdToken(idToken: string): Promise<GoogleWorkspaceClaims> {
    const { payload } = await jwtVerify(idToken, jwks, {
      audience: opts.clientId,
      algorithms: ["RS256"],
    });

    const iss = typeof payload.iss === "string" ? payload.iss : "";
    if (!GOOGLE_ISSUERS.has(iss)) throw new Error("invalid google id_token issuer");

    const nonce = typeof payload.nonce === "string" ? payload.nonce : "";
    if (!oauthTimingSafeEqual(nonce, opts.nonce)) throw new Error("invalid google id_token nonce");

    if (payload.email_verified !== true) {
      throw new Error("google id_token email_verified is not true");
    }

    const sub = typeof payload.sub === "string" ? payload.sub : "";
    if (!sub) throw new Error("google id_token missing sub");

    const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
    if (!email) throw new Error("google id_token missing email");

    const name =
      (typeof payload.name === "string" && payload.name) ||
      email.split("@")[0] ||
      "User";

    const hd = typeof payload.hd === "string" ? payload.hd.toLowerCase() : undefined;
    const emailDomain = email.includes("@") ? email.split("@").pop()!.toLowerCase() : "";

    if (!hd || !allowed.includes(hd)) {
      throw new Error("google id_token hd not in GOOGLE_AUTH_ALLOWED_DOMAINS");
    }
    if (!emailDomain || !allowed.includes(emailDomain)) {
      throw new Error("google email domain not in GOOGLE_AUTH_ALLOWED_DOMAINS");
    }

    return { sub, email, name, hd };
  };
}

/** Parse comma-separated domain allowlist into lowercase trimmed entries. */
export function parseDomainAllowlist(raw: string | undefined | null): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);
}
