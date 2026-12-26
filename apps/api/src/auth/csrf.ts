import type { FastifyRequest } from "fastify";
import type { Config } from "../config.js";

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function originOf(raw: string): string | null {
  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

/** Origins allowed to mutate `/v1/admin/*` (PUBLIC_BASE_URL + WEB_BASE_URL). */
export function adminCsrfOrigins(config: Config): string[] {
  const out: string[] = [];
  for (const raw of [config.PUBLIC_BASE_URL, config.WEB_BASE_URL]) {
    const origin = originOf(raw);
    if (origin) out.push(origin);
  }
  return [...new Set(out)];
}

/**
 * CSRF defense-in-depth for mutating admin routes.
 * - Browser requests with `Origin` / `Referer` must match a configured public/web origin.
 * - Non-browser API clients that send neither header are allowed (session cookie still required).
 */
export function mutatingAdminOriginAllowed(
  req: FastifyRequest,
  allowedOrigins: string[],
): boolean {
  const allowed = new Set(allowedOrigins);
  const originHeader = req.headers.origin;
  if (typeof originHeader === "string" && originHeader) {
    // Present Origin (including the opaque "null") must match a configured origin.
    return allowed.has(originHeader);
  }
  const referer = req.headers.referer;
  if (typeof referer === "string" && referer) {
    const origin = originOf(referer);
    return origin !== null && allowed.has(origin);
  }
  return true;
}

export function isMutatingAdminRequest(req: FastifyRequest): boolean {
  const path = (req.url.split("?")[0] ?? "").replace(/\/+$/, "") || "/";
  return MUTATING.has(req.method) && path.startsWith("/v1/admin");
}
