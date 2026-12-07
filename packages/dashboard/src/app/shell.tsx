/**
 * The frame every page shares: a sticky top bar and a centred content column.
 * Each page renders its own `<Shell active="...">` rather than the layout doing
 * it, because only the page knows which link is current, and finding out in the
 * layout would need a client component (this app ships no client JavaScript).
 */

import Link from "next/link";
import type { ReactNode } from "react";
import { PRODUCT_NAME, REPO_URL } from "@/lib/product";

export type NavKey = "home" | "anomalies" | "services" | "costs" | "docs";

const LINKS: Array<{ key: NavKey; href: string; label: string }> = [
  { key: "home", href: "/", label: "Overview" },
  { key: "anomalies", href: "/anomalies", label: "Anomalies" },
  { key: "services", href: "/services", label: "Services" },
  { key: "costs", href: "/costs", label: "Cost" },
  { key: "docs", href: "/docs", label: "Docs" },
];

/** A sonar mark: a point, and the rings it sends out. Decorative. */
export function Mark({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" className="mark-logo">
      <circle cx="12" cy="12" r="2.4" fill="currentColor" />
      <path d="M12 6.2a5.8 5.8 0 0 1 5.8 5.8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M12 2.2a9.8 9.8 0 0 1 9.8 9.8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" opacity=".55" />
    </svg>
  );
}

export function SiteNav({ active }: { active: NavKey }) {
  return (
    <header className="sitebar">
      <nav className="sitebar-inner" aria-label="Main">
        <Link href="/" className="brand">
          <Mark />
          <span>{PRODUCT_NAME}</span>
        </Link>
        <div className="links">
          {LINKS.map((link) => (
            <Link key={link.key} href={link.href} aria-current={link.key === active ? "page" : undefined}>
              {link.label}
            </Link>
          ))}
        </div>
        <span className="readonly" title="Nothing on these pages can change data or spend model quota">
          read-only
        </span>
        <a className="ext" href={REPO_URL} rel="noreferrer">
          GitHub
        </a>
      </nav>
    </header>
  );
}

export function Shell({ active, children }: { active: NavKey; children: ReactNode }) {
  return (
    <>
      <SiteNav active={active} />
      <main className="wrap">{children}</main>
    </>
  );
}
