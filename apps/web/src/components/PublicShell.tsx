import type { ReactNode } from "react";
import { BrandMark, useBrand } from "../lib/brand.js";

export interface PublicShellProps {
  children: ReactNode;
}

/** Public chrome for the invitee flow (booking, confirmation, manage, poll,
 *  routing). A centered, branded frame so every public page reads as a
 *  trustworthy product surface rather than a bare form. */
export function PublicShell({ children }: PublicShellProps) {
  const brand = useBrand();
  const brandHref = brand.websiteUrl || "/";
  const footer = brand.footerText || (brand.websiteUrl
    ? undefined
    : `Scheduling by ${brand.brandName}`);
  return (
    <div className="public-shell">
      <header className="public-head">
        <a className="brand" href={brandHref} aria-label={brand.brandName}>
          <BrandMark size={20} />
          {brand.brandName}
        </a>
      </header>
      <div className="public-body">{children}</div>
      <footer className="public-foot">
        {brand.footerText ? (
          brand.footerText
        ) : brand.websiteUrl ? (
          <>Scheduling by <a href={brand.websiteUrl}>{brand.brandName}</a></>
        ) : (
          footer
        )}
      </footer>
    </div>
  );
}
