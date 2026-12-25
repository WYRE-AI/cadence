import { useEffect, useState } from "react";
import { BrandMark, brand } from "../lib/brand.js";

/** Public front door for staff. Booking invitees arrive at /:eventTypeId
 *  directly; this is the branded sign-in. If a session already exists, bounce
 *  straight to /admin so a logged-in user never sees the sign-in button again. */
export function Landing() {
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    let cancelled = false;
    fetch("/v1/auth/me", { credentials: "include" })
      .then((r) => {
        if (!cancelled && r.ok) {
          window.location.replace("/admin");
        } else if (!cancelled) {
          setChecking(false);
        }
      })
      .catch(() => { if (!cancelled) setChecking(false); });
    return () => { cancelled = true; };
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
          <BrandMark size={56} title={brand.name} />
        </span>
        <h1 style={{ fontSize: 32, margin: "var(--s-4) 0 var(--s-1)" }}>{brand.name}</h1>
        <p className="muted" style={{ margin: "0 0 var(--s-6)", fontSize: 15 }}>
          Sign in to manage your event types and availability.
        </p>
        <a href="/v1/auth/login" className="btn-primary" style={{ width: "100%" }}>
          Sign in with Microsoft
        </a>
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
