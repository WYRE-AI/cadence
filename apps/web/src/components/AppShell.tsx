import type { ReactNode } from "react";
import { NavLink } from "react-router";
import { CalendarIcon, ClockIcon, ChartIcon, RouteIcon, TrendIcon, LinkIcon, SignOutIcon, PaletteIcon, type IconProps } from "./icons.js";
import type { AdminApiClient } from "../api/admin.js";
import { useMe } from "../api/adminQueries.js";
import { BrandMark, useBrand } from "../lib/brand.js";

interface NavEntry { to: string; label: string; icon: (p: IconProps) => ReactNode; end?: boolean; }

const NAV: NavEntry[] = [
  { to: "/admin", label: "Event types", icon: CalendarIcon, end: true },
  { to: "/admin/availability", label: "Availability", icon: ClockIcon },
  { to: "/admin/polls", label: "Polls", icon: ChartIcon },
  { to: "/admin/routing-forms", label: "Routing forms", icon: RouteIcon },
  { to: "/admin/analytics", label: "Analytics", icon: TrendIcon },
  { to: "/admin/calendars", label: "Calendars", icon: LinkIcon },
  { to: "/admin/branding", label: "Branding", icon: PaletteIcon },
];

export async function signOut(): Promise<void> {
  let redirected = false;
  try {
    const res = await fetch("/v1/auth/logout", { method: "POST", credentials: "include" });
    if (res.ok && res.status !== 204) {
      const body = (await res.json().catch(() => null)) as { logoutUrl?: string } | null;
      if (body?.logoutUrl) {
        redirected = true;
        window.location.href = body.logoutUrl;
        return;
      }
    }
  } finally {
    if (!redirected) {
      window.location.href = "/";
    }
  }
}

export interface AppShellProps {
  api: AdminApiClient;
  children: ReactNode;
}

/** Persistent admin layout: a fixed sidebar (brand, primary nav, signed-in
 *  user) beside the scrollable page content. Wraps every authenticated admin
 *  route so the console reads as one product, not a set of loose pages. */
export function AppShell({ api, children }: AppShellProps) {
  const me = useMe(api);
  const brand = useBrand();
  return (
    <div className="shell">
      <aside className="shell-sidebar">
        <NavLink to="/admin" end className="shell-brand">
          <BrandMark size={22} />
          {brand.brandName}
        </NavLink>
        <nav className="shell-nav" aria-label="Primary">
          {NAV.map(({ to, label, icon: Glyph, end }) => (
            <NavLink key={to} to={to} end={end} className="nav-item">
              <Glyph size={18} />
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>
        <div className="shell-spacer" />
        <div className="shell-user">
          <span className="who">
            <div className="name">{me.data?.name ?? "—"}</div>
            <div className="sub">{me.data?.email ?? ""}</div>
          </span>
          <button className="icon-btn" onClick={signOut} aria-label="Sign out" title="Sign out">
            <SignOutIcon size={18} />
          </button>
        </div>
      </aside>
      <main className="shell-main">{children}</main>
    </div>
  );
}

export interface PageHeaderProps {
  title: string;
  lede?: string;
  actions?: ReactNode;
}

/** Consistent page heading: a title, optional one-line description, and a
 *  right-aligned action slot. Used inside `.page-pad` on every admin page. */
export function PageHeader({ title, lede, actions }: PageHeaderProps) {
  return (
    <header className="page-head">
      <div className="titles">
        <h1>{title}</h1>
        {lede && <p className="lede">{lede}</p>}
      </div>
      {actions && <div className="actions">{actions}</div>}
    </header>
  );
}
