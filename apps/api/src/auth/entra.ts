import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

export interface EntraClaims {
  oid: string;
  email: string;
  name: string;
  /**
   * True when the ID token carries a non-empty `email` claim. `preferred_username`
   * alone is not treated as an account-linking claim.
   */
  emailClaimPresent: boolean;
}

export interface IdTokenVerifierOptions {
  tenantId: string;
  clientId: string;
  /** injectable for tests; defaults to Microsoft's tenant JWKS */
  jwks?: JWTVerifyGetKey;
}

/**
 * Microsoft Entra v2.0 JWKS endpoint. Per OIDC discovery's `jwks_uri` this is
 * /{tenant}/discovery/v2.0/keys — NOT /{tenant}/v2.0/.well-known/jwks.json,
 * which 404s and surfaces as "JOSEError: Expected 200 OK from the JSON Web Key
 * Set HTTP response" on the first real sign-in.
 */
export function microsoftJwksUrl(tenantId: string): string {
  return `https://login.microsoftonline.com/${tenantId}/discovery/v2.0/keys`;
}

export function makeIdTokenVerifier(opts: IdTokenVerifierOptions) {
  const issuer = `https://login.microsoftonline.com/${opts.tenantId}/v2.0`;
  const jwks = opts.jwks ?? createRemoteJWKSet(new URL(microsoftJwksUrl(opts.tenantId)));
  return async function verifyIdToken(idToken: string): Promise<EntraClaims> {
    const { payload } = await jwtVerify(idToken, jwks, { issuer, audience: opts.clientId });
    if (payload.tid !== opts.tenantId) throw new Error("token tenant does not match ENTRA_TENANT_ID");
    const oid = payload.oid as string | undefined;
    if (!oid) throw new Error("id_token missing oid");
    const emailClaim = typeof payload.email === "string" ? payload.email.trim() : "";
    const preferredUsername =
      typeof payload.preferred_username === "string" ? payload.preferred_username : undefined;
    const emailFallback = typeof payload.email === "string" ? payload.email : "";
    return {
      oid,
      // Keep the base contact/calendar destination: preferred_username ?? email.
      // A differing `email` claim must not silently redirect host mail or Graph.
      email: preferredUsername ?? emailFallback,
      name: (payload.name as string) ?? "",
      emailClaimPresent: emailClaim.length > 0,
    };
  };
}

export interface AuthorizeUrlOptions {
  tenantId: string;
  clientId: string;
  redirectUri: string;
  state: string;
}

const SCOPES = ["openid", "profile", "email", "offline_access", "https://graph.microsoft.com/Calendars.ReadWrite"];

export function buildAuthorizeUrl(o: AuthorizeUrlOptions): string {
  const url = new URL(`https://login.microsoftonline.com/${o.tenantId}/oauth2/v2.0/authorize`);
  url.searchParams.set("client_id", o.clientId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", o.redirectUri);
  url.searchParams.set("response_mode", "query");
  url.searchParams.set("scope", SCOPES.join(" "));
  url.searchParams.set("state", o.state);
  return url.toString();
}

export interface TokenSet {
  idToken: string;
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

/** Port: exchange an auth code for tokens. Real impl calls Microsoft; tests pass a fake. */
export type TokenExchanger = (code: string) => Promise<TokenSet>;

export interface MsftRefresherOptions {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  fetchImpl?: typeof fetch;
}

/** Exchange a refresh_token for a fresh TokenSet. */
export function makeMsftTokenRefresher(o: MsftRefresherOptions): (refreshToken: string) => Promise<TokenSet> {
  const doFetch = o.fetchImpl ?? fetch;
  return async (refreshToken: string): Promise<TokenSet> => {
    const body = new URLSearchParams({
      client_id: o.clientId,
      client_secret: o.clientSecret,
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      scope: ["openid", "profile", "email", "offline_access", "https://graph.microsoft.com/Calendars.ReadWrite"].join(" "),
    });
    const res = await doFetch(`https://login.microsoftonline.com/${o.tenantId}/oauth2/v2.0/token`, {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body,
    });
    if (!res.ok) throw new Error(`token refresh failed: ${res.status}`);
    const json = (await res.json()) as { id_token?: string; access_token: string; refresh_token?: string; expires_in: number };
    return { idToken: json.id_token ?? "", accessToken: json.access_token, refreshToken: json.refresh_token ?? refreshToken, expiresIn: json.expires_in };
  };
}

export interface MsftExchangerOptions {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  /** injectable fetch for tests */
  fetchImpl?: typeof fetch;
}

export function makeMsftTokenExchanger(o: MsftExchangerOptions): TokenExchanger {
  const doFetch = o.fetchImpl ?? fetch;
  return async (code: string): Promise<TokenSet> => {
    const body = new URLSearchParams({
      client_id: o.clientId,
      client_secret: o.clientSecret,
      grant_type: "authorization_code",
      code,
      redirect_uri: o.redirectUri,
      scope: SCOPES.join(" "),
    });
    const res = await doFetch(`https://login.microsoftonline.com/${o.tenantId}/oauth2/v2.0/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
    });
    if (!res.ok) throw new Error(`token exchange failed: ${res.status}`);
    const json = (await res.json()) as { id_token: string; access_token: string; refresh_token: string; expires_in: number };
    return { idToken: json.id_token, accessToken: json.access_token, refreshToken: json.refresh_token, expiresIn: json.expires_in };
  };
}
