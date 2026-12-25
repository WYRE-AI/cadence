import { describe, it, expect, vi, afterEach } from "vitest";
import { signOut } from "../src/components/AppShell.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("signOut (Cloudflare Access logout)", () => {
  it("keeps the Access logout URL and does not overwrite it with /", async () => {
    const logoutUrl = "https://acme.cloudflareaccess.com/cdn-cgi/access/logout";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ logoutUrl }),
      })),
    );

    const assigned: string[] = [];
    const loc = { href: "http://localhost/admin" };
    Object.defineProperty(window, "location", {
      configurable: true,
      value: {
        get href() {
          return loc.href;
        },
        set href(v: string) {
          assigned.push(v);
          loc.href = v;
        },
      },
    });

    await signOut();
    expect(assigned).toEqual([logoutUrl]);
    expect(loc.href).toBe(logoutUrl);
  });

  it("redirects home when logout is a 204 with no Access URL", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 204,
        json: async () => null,
      })),
    );

    const assigned: string[] = [];
    const loc = { current: "http://localhost/admin" };
    Object.defineProperty(window, "location", {
      configurable: true,
      value: {
        get href() {
          return loc.current;
        },
        set href(v: string) {
          assigned.push(v);
          loc.current = v;
        },
      },
    });

    await signOut();
    expect(assigned).toEqual(["/"]);
  });
});
