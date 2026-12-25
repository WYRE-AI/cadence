import { describe, it, expect } from "vitest";
import { enabledAuthProviders, isEntraAuthEnabled, isEntraEnabled, loadConfig } from "../src/config.js";

const entra = {
  ENTRA_TENANT_ID: "tenant",
  ENTRA_CLIENT_ID: "client",
  ENTRA_CLIENT_SECRET: "secret",
};

describe("Entra login vs Graph credentials", () => {
  it("keeps Graph credentials while disabling Entra staff login", () => {
    const cfg = loadConfig({ ...entra, ENTRA_AUTH_ENABLED: "false" });
    expect(isEntraEnabled(cfg)).toBe(true);
    expect(isEntraAuthEnabled(cfg)).toBe(false);
    expect(enabledAuthProviders(cfg)).not.toContain("entra");
  });

  it("registers Entra login by default when credentials are set", () => {
    const cfg = loadConfig(entra);
    expect(isEntraAuthEnabled(cfg)).toBe(true);
    expect(enabledAuthProviders(cfg)).toContain("entra");
  });
});
