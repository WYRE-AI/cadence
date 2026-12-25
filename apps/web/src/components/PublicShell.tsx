import type { ReactNode } from "react";
import { BrandMark, brand } from "../lib/brand.js";

export interface PublicShellProps {
  children: ReactNode;
}

/** Public chrome for the invitee flow (booking, confirmation, manage, poll,
 *  routing). A centered, branded frame so every public page reads as a
 *  trustworthy product surface rather than a bare form. */
export function PublicShell({ children }: PublicShellProps) {
  const brandHref = brand.websiteUrl || "/";
  const brandLabel = brand.websiteUrl ? brand.name : brand.name;
  return (
    <div className="public-shell">
      <header className="public-head">
        <a className="brand" href={brandHref} aria-label={brandLabel}>
          <BrandMark size={20} />
          {brand.name}
        </a>
      </header>
      <div className="public-body">{children}</div>
      <footer className="public-foot">
        {brand.websiteUrl ? (
          <>Scheduling by <a href={brand.websiteUrl}>{brand.name}</a></>
        ) : (
          <>Scheduling by {brand.name}</>
        )}
      </footer>
    </div>
  );
}
