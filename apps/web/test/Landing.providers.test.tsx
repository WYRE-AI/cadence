import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { Landing } from "../src/pages/Landing.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Landing provider discovery", () => {
  it("shows the configuration message when the API returns an empty provider list", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo) => {
        const url = String(input);
        if (url.includes("/v1/auth/me")) return { ok: false, status: 401 };
        if (url.includes("/v1/auth/providers")) {
          return { ok: true, json: async () => ({ providers: [] }) };
        }
        return { ok: false, status: 404 };
      }),
    );
    render(<Landing />);
    await waitFor(() => {
      expect(screen.getByText(/No sign-in providers are configured/i)).toBeTruthy();
    });
    expect(screen.queryByText(/Sign in with Microsoft/i)).toBeNull();
  });
});
