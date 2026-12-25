import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { startTestDb, type TestDb } from "./helpers/pg.js";
import { makeDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { BrandingService, brandingDefaultsFromEnv } from "../src/services/branding.js";
import { brandingOverridesInput } from "@cadence/shared";
import { signSession } from "../src/auth/session.js";
import { configureEmailBrand, getEmailBrand, resetEmailBrand, inviteeConfirmation } from "@cadence/emails";

const SECRET = "s".repeat(48);
let tdb: TestDb;
let db: Db;
let userId: string;

beforeAll(async () => {
  tdb = await startTestDb();
  db = makeDb(tdb.url).db;
  const [u] = await tdb.sql<{ id: string }[]>`
    INSERT INTO users (entra_oid, email, name, slug)
    VALUES ('brand-admin', 'admin@example.com', 'Admin', 'admin')
    RETURNING id`;
  userId = u!.id;
}, 120_000);

afterAll(async () => {
  await tdb?.stop();
});

beforeEach(async () => {
  await tdb.sql`
    UPDATE branding_settings SET
      brand_name = NULL, tagline = NULL, logo_url = NULL, website_url = NULL,
      support_email = NULL, primary_color = NULL, accent_color = NULL, footer_text = NULL
    WHERE id = 1`;
  resetEmailBrand();
});

function defaults() {
  return brandingDefaultsFromEnv({
    BRAND_NAME: "EnvCadence",
    BRAND_TAGLINE: "Env tagline",
    BRAND_LOGO_URL: "https://cdn.example.com/logo.png",
    BRAND_WEBSITE_URL: "https://example.com",
    BRAND_SUPPORT_EMAIL: "support@example.com",
    BRAND_PRIMARY_COLOR: "#112233",
    BRAND_ACCENT_COLOR: "#445566",
    BRAND_FOOTER_TEXT: "Env footer",
  });
}

async function appWithBranding() {
  const branding = new BrandingService(db, defaults(), { ttlMs: 0 });
  return buildApp({
    config: loadConfig({ SESSION_SECRET: SECRET }),
    brandingDeps: { db, sessionSecret: SECRET, branding },
  });
}

describe("brandingOverridesInput validation", () => {
  it("rejects javascript: and data: URLs", () => {
    expect(brandingOverridesInput.safeParse({ logoUrl: "javascript:alert(1)" }).success).toBe(false);
    expect(brandingOverridesInput.safeParse({ websiteUrl: "data:text/html,hi" }).success).toBe(false);
  });

  it("rejects CSS-injection hex colors", () => {
    expect(brandingOverridesInput.safeParse({ primaryColor: "red; } body {" }).success).toBe(false);
    expect(brandingOverridesInput.safeParse({ accentColor: "#fff" }).success).toBe(false);
    expect(brandingOverridesInput.safeParse({ primaryColor: "#00C9DB" }).success).toBe(true);
  });

  it("accepts http(s) URLs and clears empty strings to null", () => {
    const parsed = brandingOverridesInput.parse({
      brandName: "  Acme  ",
      logoUrl: "https://cdn.example.com/a.png",
      websiteUrl: "",
      tagline: null,
    });
    expect(parsed.brandName).toBe("Acme");
    expect(parsed.logoUrl).toBe("https://cdn.example.com/a.png");
    expect(parsed.websiteUrl).toBeNull();
    expect(parsed.tagline).toBeNull();
  });
});

describe("BrandingService", () => {
  it("merges DB overrides over env defaults", async () => {
    const svc = new BrandingService(db, defaults(), { ttlMs: 0 });
    const before = await svc.getResolved();
    expect(before.brandName).toBe("EnvCadence");
    expect(before.hasOverrides).toBe(false);

    const after = await svc.updateOverrides(
      {
        brandName: "Override Co",
        tagline: null,
        logoUrl: null,
        websiteUrl: null,
        supportEmail: null,
        primaryColor: "#AABBCC",
        accentColor: null,
        footerText: null,
      },
      userId,
    );
    expect(after.brandName).toBe("Override Co");
    expect(after.primaryColor).toBe("#AABBCC");
    expect(after.accentColor).toBe("#445566"); // env default
    expect(after.hasOverrides).toBe(true);
  });

  it("syncEmailBrand reloads branding written by another process", async () => {
    const svc = new BrandingService(db, defaults(), { ttlMs: 60_000 });
    await svc.syncEmailBrand();
    expect(getEmailBrand().name).toBe("EnvCadence");
    await tdb.sql`UPDATE branding_settings SET brand_name = 'ReplicaBrand' WHERE id = 1`;
    await svc.syncEmailBrand();
    expect(getEmailBrand().name).toBe("ReplicaBrand");
  });

  it("reset clears overrides back to env defaults", async () => {
    const svc = new BrandingService(db, defaults(), { ttlMs: 0 });
    await svc.updateOverrides(
      {
        brandName: "Temp",
        tagline: null,
        logoUrl: null,
        websiteUrl: null,
        supportEmail: null,
        primaryColor: null,
        accentColor: null,
        footerText: null,
      },
      userId,
    );
    const reset = await svc.resetOverrides(userId);
    expect(reset.brandName).toBe("EnvCadence");
    expect(reset.hasOverrides).toBe(false);
  });
});

describe("branding routes", () => {
  it("GET /v1/branding is public", async () => {
    const app = await appWithBranding();
    const res = await app.inject({ method: "GET", url: "/v1/branding" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ brandName: "EnvCadence", hasOverrides: false });
    await app.close();
  });

  it("PUT/DELETE /v1/admin/branding require a session", async () => {
    const app = await appWithBranding();
    const put = await app.inject({
      method: "PUT",
      url: "/v1/admin/branding",
      payload: { brandName: "Nope" },
    });
    expect(put.statusCode).toBe(401);
    const del = await app.inject({ method: "DELETE", url: "/v1/admin/branding" });
    expect(del.statusCode).toBe(401);
    await app.close();
  });

  it("admin can save and reset branding", async () => {
    const app = await appWithBranding();
    const session = await signSession({ userId }, SECRET);
    const put = await app.inject({
      method: "PUT",
      url: "/v1/admin/branding",
      cookies: { cadence_session: session },
      payload: {
        brandName: "AdminBrand",
        primaryColor: "#123456",
        logoUrl: "https://cdn.example.com/admin.png",
      },
    });
    expect(put.statusCode).toBe(200);
    expect(put.json()).toMatchObject({
      brandName: "AdminBrand",
      primaryColor: "#123456",
      hasOverrides: true,
    });

    const pub = await app.inject({ method: "GET", url: "/v1/branding" });
    expect(pub.json().brandName).toBe("AdminBrand");

    const reset = await app.inject({
      method: "DELETE",
      url: "/v1/admin/branding",
      cookies: { cadence_session: session },
    });
    expect(reset.statusCode).toBe(200);
    expect(reset.json()).toMatchObject({ brandName: "EnvCadence", hasOverrides: false });
    await app.close();
  });

  it("rejects mutating branding from a foreign Origin (CSRF defense-in-depth)", async () => {
    const app = await appWithBranding();
    const session = await signSession({ userId }, SECRET);
    const put = await app.inject({
      method: "PUT",
      url: "/v1/admin/branding",
      cookies: { cadence_session: session },
      headers: { origin: "https://evil.example" },
      payload: { brandName: "Hijack" },
    });
    expect(put.statusCode).toBe(403);
    expect(put.json()).toMatchObject({ error: "forbidden_origin" });
    await app.close();
  });

  it("allows mutating branding from the configured web Origin", async () => {
    const app = await appWithBranding();
    const session = await signSession({ userId }, SECRET);
    const put = await app.inject({
      method: "PUT",
      url: "/v1/admin/branding",
      cookies: { cadence_session: session },
      headers: { origin: "http://localhost:5173" },
      payload: { brandName: "SameOrigin" },
    });
    expect(put.statusCode).toBe(200);
    expect(put.json()).toMatchObject({ brandName: "SameOrigin" });
    await app.close();
  });

  it("rejects unsafe URLs and colors on PUT", async () => {
    const app = await appWithBranding();
    const session = await signSession({ userId }, SECRET);
    const badUrl = await app.inject({
      method: "PUT",
      url: "/v1/admin/branding",
      cookies: { cadence_session: session },
      payload: { logoUrl: "javascript:alert(1)" },
    });
    expect(badUrl.statusCode).toBe(400);
    const badColor = await app.inject({
      method: "PUT",
      url: "/v1/admin/branding",
      cookies: { cadence_session: session },
      payload: { accentColor: "red; } body {" },
    });
    expect(badColor.statusCode).toBe(400);
    await app.close();
  });
});

describe("email branding from resolved DB branding", () => {
  it("renders escaped brand name/logo from configureEmailBrand", () => {
    configureEmailBrand({
      name: 'Acme <script>',
      logoUrl: "https://cdn.example.com/logo.png",
      websiteUrl: "https://acme.example",
      footerLabel: "Acme footer",
      primaryColor: "#ABCDEF",
      accentColor: "#123456",
    });
    const brand = getEmailBrand();
    expect(brand.name).toBe("Acme <script>");
    expect(brand.accentColor).toBe("#123456");

    const rendered = inviteeConfirmation({
      bookingId: "b1",
      eventTitle: "Intro",
      start: "2026-06-01T15:00:00.000Z",
      end: "2026-06-01T15:30:00.000Z",
      timezone: "UTC",
      host: { name: "Host", email: "h@example.com" },
      invitee: { name: "Guest", email: "g@example.com" },
      location: "phone",
      publicBaseUrl: "https://app.example",
      rescheduleToken: "r",
      cancelToken: "c",
    });
    expect(rendered.html).toContain("Acme &lt;script&gt;");
    expect(rendered.html).not.toContain("<script>");
    expect(rendered.html).toContain("#123456");
    expect(rendered.html).toContain("#ABCDEF");
  });
});
