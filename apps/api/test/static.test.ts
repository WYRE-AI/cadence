import { describe, it, expect, beforeAll } from "vitest";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildApp } from "../src/app.js";

let dist: string;
beforeAll(() => {
  dist = mkdtempSync(join(tmpdir(), "cadence-web-"));
  writeFileSync(join(dist, "index.html"), "<!doctype html><title>Cadence</title>");
  mkdirSync(join(dist, "assets"));
  writeFileSync(join(dist, "assets", "app.js"), "console.log('hi')");
});

describe("static SPA serving", () => {
  it("serves index.html at /", async () => {
    const app = await buildApp({ skipDb: true, webDist: dist });
    const res = await app.inject({ method: "GET", url: "/" });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("Cadence");
    await app.close();
  });

  it("serves a built asset", async () => {
    const app = await buildApp({ skipDb: true, webDist: dist });
    const res = await app.inject({ method: "GET", url: "/assets/app.js" });
    expect(res.statusCode).toBe(200);
    await app.close();
  });

  it("falls back to index.html for an unknown SPA route", async () => {
    const app = await buildApp({ skipDb: true, webDist: dist });
    const res = await app.inject({ method: "GET", url: "/admin/availability" });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("Cadence");
    await app.close();
  });

  it("still returns JSON 200 for /health (not the SPA)", async () => {
    const app = await buildApp({ skipDb: true, webDist: dist });
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok" });
    await app.close();
  });
});
