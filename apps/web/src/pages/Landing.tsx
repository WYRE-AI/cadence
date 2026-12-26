import { useEffect, useState } from "react";
import type { AuthProviderId, AuthProvidersResponse } from "@cadence/shared";
import { BrandMark, useBrand } from "../lib/brand.js";

const PROVIDER_LABEL: Record<AuthProviderId, string> = {
  entra: "Sign in with Microsoft",
  google: "Sign in with Google",
  cloudflare: "Sign in with Cloudflare Access",
};

const PROVIDER_HREF: Record<AuthProviderId, string> = {
  entra: "/v1/auth/login",
  google: "/v1/auth/google-workspace/login",
  cloudflare: "/v1/auth/cloudflare/login",
};

/** Public front door for staff. Booking invitees arrive at /:eventTypeId
 *  directly; this is the branded sign-in. If a session already exists, bounce
 *  straight to /admin so a logged-in user never sees the sign-in button again. */
export function Landing() {
  const brand = useBrand();
  const [checking, setChecking] = useState(true);
  const [providers, setProviders] = useState<AuthProviderId[]>(["entra"]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      fetch("/v1/auth/me", { credentials: "include" }),
      fetch("/v1/auth/providers").then(async (r) => {
        if (!r.ok) return null;
        return (await r.json()) as AuthProvidersResponse;
      }).catch(() => null),
    ])
      .then(([me, providerBody]) => {
        if (cancelled) return;
        if (me.ok) {
          window.location.replace("/admin");
          return;
        }
        if (Array.isArray(providerBody?.providers)) {
          setProviders(providerBody.providers);
          // Cloudflare Access: seamless exchange when already behind Access.
          if (providerBody.providers.includes("cloudflare") && providerBody.providers.length === 1) {
            window.location.replace("/v1/auth/cloudflare/login");
            return;
          }
        }
        setChecking(false);
      })
      .catch(() => {
        if (!cancelled) setChecking(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (checking) {
    return (
      <div style={{ minHeight: "100vh", display: "grid", placeItems: "center" }}>
        <span className="faint" role="status">Loading…</span>
      </div>
    );
  }

  return (
    <div
      style={{
        minHeight: "100vh",
        display: "grid",
        placeItems: "center",
        padding: "var(--s-6)",
        background:
          "radial-gradient(120% 120% at 50% 0%, var(--cadence-cyan-tint) 0%, var(--bg) 42%)",
      }}
    >
      <div
        className="card card-pad-lg"
        style={{ maxWidth: 420, width: "100%", textAlign: "center", boxShadow: "var(--shadow-md)" }}
      >
        <span style={{ display: "inline-flex", borderRadius: "var(--r-md)" }}>
          <BrandMark size={56} title={brand.brandName} />
        </span>
        <h1 style={{ fontSize: 32, margin: "var(--s-4) 0 var(--s-1)" }}>{brand.brandName}</h1>
        <p className="muted" style={{ margin: "0 0 var(--s-6)", fontSize: 15 }}>
          {brand.tagline || "Sign in to manage your event types and availability."}
        </p>
        <div style={{ display: "grid", gap: "var(--s-3)" }}>
          {providers.map((p) => (
            <a
              key={p}
              href={PROVIDER_HREF[p]}
              className={p === providers[0] ? "btn-primary" : "btn-secondary"}
              style={{ width: "100%" }}
            >
              {PROVIDER_LABEL[p]}
            </a>
          ))}
          {providers.length === 0 && (
            <p className="muted" style={{ margin: 0, fontSize: 14 }}>
              No sign-in providers are configured. Set Entra, Google Workspace, or Cloudflare Access env vars.
            </p>
          )}
        </div>
        <p
          className="faint"
          style={{
            fontSize: 13,
            margin: "var(--s-6) 0 0",
            paddingTop: "var(--s-6)",
            borderTop: "1px solid var(--border)",
          }}
        >
          Booking a meeting? Use the link your host shared with you.
        </p>
      </div>
    </div>
  );
}
