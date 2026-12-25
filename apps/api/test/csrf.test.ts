import { describe, it, expect } from "vitest";
import type { FastifyRequest } from "fastify";
import {
  adminCsrfOrigins,
  isMutatingAdminRequest,
  mutatingAdminOriginAllowed,
} from "../src/auth/csrf.js";
import { loadConfig } from "../src/config.js";

function req(partial: {
  method?: string;
  url?: string;
  origin?: string;
  referer?: string;
}): FastifyRequest {
  return {
    method: partial.method ?? "PUT",
    url: partial.url ?? "/v1/admin/branding",
    headers: {
      ...(partial.origin !== undefined ? { origin: partial.origin } : {}),
      ...(partial.referer !== undefined ? { referer: partial.referer } : {}),
    },
  } as unknown as FastifyRequest;
}

const allowed = ["http://localhost:3000", "http://localhost:5173"];

describe("admin CSRF origin check", () => {
  it("derives origins from PUBLIC_BASE_URL and WEB_BASE_URL", () => {
    const origins = adminCsrfOrigins(
      loadConfig({
        PUBLIC_BASE_URL: "https://cadence.example.com",
        WEB_BASE_URL: "https://app.example.com/",
      }),
    );
    expect(origins).toEqual(["https://cadence.example.com", "https://app.example.com"]);
  });

  it("flags mutating /v1/admin paths only", () => {
    expect(isMutatingAdminRequest(req({ method: "PUT", url: "/v1/admin/branding" }))).toBe(true);
    expect(isMutatingAdminRequest(req({ method: "GET", url: "/v1/admin/branding" }))).toBe(false);
    expect(isMutatingAdminRequest(req({ method: "POST", url: "/v1/auth/logout" }))).toBe(false);
  });

  it("rejects a cross-origin Origin header", () => {
    expect(mutatingAdminOriginAllowed(req({ origin: "https://evil.example" }), allowed)).toBe(false);
  });

  it("rejects Origin: null", () => {
    expect(mutatingAdminOriginAllowed(req({ origin: "null" }), allowed)).toBe(false);
  });

  it("accepts a matching Origin (web or public)", () => {
    expect(mutatingAdminOriginAllowed(req({ origin: "http://localhost:5173" }), allowed)).toBe(true);
    expect(mutatingAdminOriginAllowed(req({ origin: "http://localhost:3000" }), allowed)).toBe(true);
  });

  it("falls back to Referer origin when Origin is absent", () => {
    expect(
      mutatingAdminOriginAllowed(
        req({ referer: "http://localhost:5173/admin/branding" }),
        allowed,
      ),
    ).toBe(true);
    expect(
      mutatingAdminOriginAllowed(req({ referer: "https://evil.example/phish" }), allowed),
    ).toBe(false);
  });

  it("allows non-browser requests that send neither Origin nor Referer", () => {
    expect(mutatingAdminOriginAllowed(req({}), allowed)).toBe(true);
  });
});
