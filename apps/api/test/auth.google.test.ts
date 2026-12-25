import { describe, it, expect } from "vitest";
import {
  buildGoogleAuthorizeUrl,
  makeGoogleTokenExchanger,
  makeGoogleRefresher,
} from "../src/auth/google.js";

/**
 * A minimal fake `fetch` that captures the single request it receives and
 * returns a canned JSON response. Mirrors the injectable-fetch pattern used by
 * auth/entra.ts so the Google OAuth path is exercised with zero live access.
 */
function fakeFetch(json: unknown, ok = true, status = 200) {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return {
      ok,
      status,
      json: async () => json,
    } as Response;
  }) as unknown as typeof fetch;
  return { impl, calls };
}

function bodyParams(init: RequestInit | undefined): URLSearchParams {
  return new URLSearchParams(init?.body as string);
}

describe("buildGoogleAuthorizeUrl", () => {
  it("builds a Google authorize URL with the right params", () => {
    const url = new URL(buildGoogleAuthorizeUrl({
      clientId: "C",
      redirectUri: "https://cadence.example.com/v1/auth/google/callback",
      state: "xyz",
    }));
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("client_id")).toBe("C");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("redirect_uri")).toBe("https://cadence.example.com/v1/auth/google/callback");
    expect(url.searchParams.get("state")).toBe("xyz");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
  });

  it("requests the calendar + openid email scopes", () => {
    const url = new URL(buildGoogleAuthorizeUrl({ clientId: "C", redirectUri: "https://x/cb", state: "s" }));
    const scope = url.searchParams.get("scope") ?? "";
    expect(scope).toContain("https://www.googleapis.com/auth/calendar.events");
    expect(scope).toContain("https://www.googleapis.com/auth/calendar.readonly");
    expect(scope).toContain("openid");
    expect(scope).toContain("email");
  });
});

describe("makeGoogleTokenExchanger", () => {
  it("POSTs the authorization_code grant to Google's token endpoint and parses the response", async () => {
    const { impl, calls } = fakeFetch({ access_token: "at-1", refresh_token: "rt-1", expires_in: 3599 });
    const exchange = makeGoogleTokenExchanger({
      clientId: "C", clientSecret: "S", redirectUri: "https://x/cb", fetchImpl: impl,
    });

    const tokens = await exchange("auth-code-123");

    expect(tokens).toEqual({ accessToken: "at-1", refreshToken: "rt-1", expiresIn: 3599 });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://oauth2.googleapis.com/token");
    expect(calls[0].init?.method).toBe("POST");
    const params = bodyParams(calls[0].init);
    expect(params.get("grant_type")).toBe("authorization_code");
    expect(params.get("code")).toBe("auth-code-123");
    expect(params.get("client_id")).toBe("C");
    expect(params.get("client_secret")).toBe("S");
    expect(params.get("redirect_uri")).toBe("https://x/cb");
  });

  it("leaves refreshToken undefined when Google omits one", async () => {
    const { impl } = fakeFetch({ access_token: "at-only", expires_in: 3600 });
    const exchange = makeGoogleTokenExchanger({ clientId: "C", clientSecret: "S", redirectUri: "https://x/cb", fetchImpl: impl });
    const tokens = await exchange("code");
    expect(tokens).toEqual({ accessToken: "at-only", refreshToken: undefined, expiresIn: 3600 });
  });

  it("throws when the token endpoint returns a non-2xx", async () => {
    const { impl } = fakeFetch({ error: "invalid_grant" }, false, 400);
    const exchange = makeGoogleTokenExchanger({ clientId: "C", clientSecret: "S", redirectUri: "https://x/cb", fetchImpl: impl });
    await expect(exchange("bad")).rejects.toThrow(/token exchange failed: 400/);
  });
});

describe("makeGoogleRefresher", () => {
  it("POSTs the refresh_token grant and parses a fresh access token", async () => {
    const { impl, calls } = fakeFetch({ access_token: "at-2", expires_in: 3000 });
    const refresh = makeGoogleRefresher({ clientId: "C", clientSecret: "S", fetchImpl: impl });

    const tokens = await refresh("rt-existing");

    // Google omits refresh_token on refresh — we keep the existing one.
    expect(tokens).toEqual({ accessToken: "at-2", refreshToken: "rt-existing", expiresIn: 3000 });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://oauth2.googleapis.com/token");
    expect(calls[0].init?.method).toBe("POST");
    const params = bodyParams(calls[0].init);
    expect(params.get("grant_type")).toBe("refresh_token");
    expect(params.get("refresh_token")).toBe("rt-existing");
    expect(params.get("client_id")).toBe("C");
    expect(params.get("client_secret")).toBe("S");
  });

  it("prefers a rotated refresh_token when Google returns one", async () => {
    const { impl } = fakeFetch({ access_token: "at-3", refresh_token: "rt-rotated", expires_in: 3000 });
    const refresh = makeGoogleRefresher({ clientId: "C", clientSecret: "S", fetchImpl: impl });
    const tokens = await refresh("rt-old");
    expect(tokens.refreshToken).toBe("rt-rotated");
  });

  it("throws when the refresh fails", async () => {
    const { impl } = fakeFetch({ error: "invalid_grant" }, false, 401);
    const refresh = makeGoogleRefresher({ clientId: "C", clientSecret: "S", fetchImpl: impl });
    await expect(refresh("expired")).rejects.toThrow(/token refresh failed: 401/);
  });
});
