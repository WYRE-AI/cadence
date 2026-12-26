import { useEffect, useRef, useState, type FormEvent } from "react";
import type { ResolvedBranding } from "@cadence/shared";
import type { AdminApiClient } from "../../api/admin.js";
import { PageHeader } from "../../components/AppShell.js";
import { BrandMark, sanitizeBrandColor, sanitizeBrandUrl, useBrand, viteBrandDefaults } from "../../lib/brand.js";

export interface BrandingPageProps {
  api: AdminApiClient;
  onSaved?: (branding: ResolvedBranding) => void;
}

type FormState = {
  brandName: string;
  tagline: string;
  logoUrl: string;
  websiteUrl: string;
  supportEmail: string;
  primaryColor: string;
  accentColor: string;
  footerText: string;
};

function toForm(b: ResolvedBranding): FormState {
  return {
    brandName: b.brandName,
    tagline: b.tagline,
    logoUrl: b.logoUrl,
    websiteUrl: b.websiteUrl,
    supportEmail: b.supportEmail,
    primaryColor: b.primaryColor,
    accentColor: b.accentColor,
    footerText: b.footerText,
  };
}

/** Admin branding settings: edit overrides, live preview, save, or reset to env defaults. */
export function BrandingPage({ api, onSaved }: BrandingPageProps) {
  const live = useBrand();
  const [form, setForm] = useState<FormState>(() => toForm(live));
  const [hasOverrides, setHasOverrides] = useState(live.hasOverrides);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const dirty = useRef(false);

  useEffect(() => {
    let cancelled = false;
    void api.getBranding().then((b) => {
      if (cancelled) return;
      if (!dirty.current) setForm(toForm(b));
      setHasOverrides(b.hasOverrides);
      setReady(true);
    }).catch(() => {
      if (!cancelled) setReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [api]);

  const preview: ResolvedBranding = {
    ...form,
    logoUrl: sanitizeBrandUrl(form.logoUrl),
    websiteUrl: sanitizeBrandUrl(form.websiteUrl),
    primaryColor: sanitizeBrandColor(form.primaryColor, viteBrandDefaults().primaryColor),
    accentColor: sanitizeBrandColor(form.accentColor, viteBrandDefaults().accentColor),
    hasOverrides,
  };

  function setField<K extends keyof FormState>(key: K, value: FormState[K]) {
    dirty.current = true;
    setForm((f) => ({ ...f, [key]: value }));
    setOk(null);
    setError(null);
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setOk(null);
    try {
      const saved = await api.saveBranding({
        brandName: form.brandName || null,
        tagline: form.tagline || null,
        logoUrl: form.logoUrl || null,
        websiteUrl: form.websiteUrl || null,
        supportEmail: form.supportEmail || null,
        primaryColor: form.primaryColor || null,
        accentColor: form.accentColor || null,
        footerText: form.footerText || null,
      });
      setForm(toForm(saved));
      setHasOverrides(saved.hasOverrides);
      setOk("Branding saved.");
      onSaved?.(saved);
      // Reload so BrandProvider + CSS vars pick up the new values everywhere.
      window.location.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  }

  async function onReset() {
    if (!window.confirm("Reset branding to environment defaults?")) return;
    setSaving(true);
    setError(null);
    try {
      const saved = await api.resetBranding();
      setForm(toForm(saved));
      setHasOverrides(false);
      setOk("Reset to environment defaults.");
      onSaved?.(saved);
      window.location.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Reset failed");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="page-pad">
      <PageHeader
        title="Branding"
        lede="Override product name, colors, and links shown on booking pages, login, and emails. Empty fields fall back to environment defaults."
      />

      <div style={{ display: "grid", gap: "var(--s-6)", gridTemplateColumns: "minmax(0, 1fr) minmax(240px, 320px)" }}>
        <form className="card card-pad" onSubmit={onSubmit} style={{ display: "grid", gap: "var(--s-4)" }} aria-busy={!ready}>
          <div className="field">
            <label htmlFor="brand-name">Brand name</label>
            <input id="brand-name" value={form.brandName} onChange={(e) => setField("brandName", e.target.value)} maxLength={80} disabled={!ready} />
          </div>
          <div className="field">
            <label htmlFor="brand-tagline">Tagline</label>
            <input id="brand-tagline" value={form.tagline} onChange={(e) => setField("tagline", e.target.value)} maxLength={160} disabled={!ready} />
          </div>
          <div className="field">
            <label htmlFor="brand-logo">Logo URL</label>
            <input id="brand-logo" value={form.logoUrl} onChange={(e) => setField("logoUrl", e.target.value)} placeholder="https://…" disabled={!ready} />
          </div>
          <div className="field">
            <label htmlFor="brand-website">Website URL</label>
            <input id="brand-website" value={form.websiteUrl} onChange={(e) => setField("websiteUrl", e.target.value)} placeholder="https://…" disabled={!ready} />
          </div>
          <div className="field">
            <label htmlFor="brand-support">Support email</label>
            <input id="brand-support" value={form.supportEmail} onChange={(e) => setField("supportEmail", e.target.value)} type="email" disabled={!ready} />
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "var(--s-3)" }}>
            <div className="field">
              <label htmlFor="brand-primary">Primary color</label>
              <input id="brand-primary" value={form.primaryColor} onChange={(e) => setField("primaryColor", e.target.value)} placeholder="#EDE947" disabled={!ready} />
            </div>
            <div className="field">
              <label htmlFor="brand-accent">Accent color</label>
              <input id="brand-accent" value={form.accentColor} onChange={(e) => setField("accentColor", e.target.value)} placeholder="#00C9DB" disabled={!ready} />
            </div>
          </div>
          <div className="field">
            <label htmlFor="brand-footer">Footer text</label>
            <input id="brand-footer" value={form.footerText} onChange={(e) => setField("footerText", e.target.value)} maxLength={240} disabled={!ready} />
          </div>

          {error && <p className="error" role="alert">{error}</p>}
          {ok && <p className="muted" role="status">{ok}</p>}

          <div style={{ display: "flex", gap: "var(--s-3)", flexWrap: "wrap" }}>
            <button type="submit" className="btn-primary" disabled={saving || !ready}>
              {saving ? "Saving…" : "Save branding"}
            </button>
            <button type="button" className="btn-secondary" disabled={saving || !hasOverrides} onClick={onReset}>
              Reset to defaults
            </button>
          </div>
          <p className="faint" style={{ margin: 0, fontSize: 13 }}>
            Env defaults: {viteBrandDefaults().brandName}
            {hasOverrides ? " · overrides active" : " · using defaults"}
          </p>
        </form>

        <aside className="card card-pad" aria-label="Live preview" style={{ alignSelf: "start" }}>
          <div className="faint" style={{ marginBottom: "var(--s-3)", fontSize: 13 }}>Preview</div>
          <div
            style={{
              padding: "var(--s-6)",
              textAlign: "center",
              background: `radial-gradient(120% 120% at 50% 0%, color-mix(in srgb, ${preview.accentColor} 12%, #fff) 0%, var(--bg) 42%)`,
              borderRadius: "var(--r-md)",
              border: "1px solid var(--border)",
            }}
          >
            {preview.logoUrl ? (
              <img src={sanitizeBrandUrl(preview.logoUrl)} alt="" width={48} height={48} style={{ objectFit: "contain" }} />
            ) : (
              <span style={{ display: "inline-flex" }}>
                <BrandMark size={48} title={preview.brandName} logoUrl="" />
              </span>
            )}
            <div style={{ fontFamily: "var(--font-heading)", fontSize: 22, marginTop: "var(--s-3)", color: "var(--fg)" }}>
              {preview.brandName || "Cadence"}
            </div>
            {preview.tagline && (
              <p className="muted" style={{ margin: "var(--s-2) 0 0", fontSize: 14 }}>{preview.tagline}</p>
            )}
            <div style={{ display: "flex", gap: 8, justifyContent: "center", marginTop: "var(--s-4)" }}>
              <span style={{ width: 28, height: 28, borderRadius: 4, background: preview.primaryColor, border: "1px solid var(--border)" }} title="Primary" />
              <span style={{ width: 28, height: 28, borderRadius: 4, background: preview.accentColor, border: "1px solid var(--border)" }} title="Accent" />
            </div>
            <p className="faint" style={{ margin: "var(--s-4) 0 0", fontSize: 12 }}>
              {preview.footerText || (preview.websiteUrl ? `Scheduling by ${preview.brandName}` : `Scheduling by ${preview.brandName}`)}
            </p>
          </div>
        </aside>
      </div>
    </div>
  );
}
