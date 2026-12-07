/**
 * The frame every documentation page shares: the sidebar, the title, and the
 * previous/next links. Pages pass their slug and write their content as
 * children; the title and summary come from lib/docs-nav.ts so the sidebar, the
 * page and the browser tab can never disagree.
 *
 * Plain server components with no client JavaScript, like the rest of the app.
 * The pages are static (no database), so they are prerendered at build time.
 */

import Link from "next/link";
import type { ReactNode } from "react";
import { docBySlug, docHref, docsByGroup, neighbours } from "@/lib/docs-nav";
import { PRODUCT_NAME } from "@/lib/product";
import { Shell } from "../shell";
import "./docs.css";

/** `generateMetadata`-free: each page exports `metadata = docMetadata("slug")`. */
export function docMetadata(slug: string) {
  const entry = docBySlug(slug);
  return { title: `${entry.title} · ${PRODUCT_NAME} docs`, description: entry.summary };
}

export function DocPage({ slug, children }: { slug: string; children: ReactNode }) {
  const entry = docBySlug(slug);
  const { prev, next } = neighbours(slug);
  return (
    <Shell active="docs">
      <div className="docs">
        <aside className="docnav" aria-label="Documentation">
          {docsByGroup().map(({ group, entries }) => (
            <div key={group} className="grp">
              <p className="grp-title">{group}</p>
              <ul>
                {entries.map((doc) => (
                  <li key={doc.slug}>
                    <Link href={docHref(doc.slug)} aria-current={doc.slug === slug ? "page" : undefined}>
                      {doc.title}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </aside>

        <article className="doc">
          <header>
            <h1>{entry.title}</h1>
            <p className="lead">{entry.summary}</p>
          </header>
          {children}
          <nav className="pager" aria-label="Previous and next page">
            {prev ? (
              <Link href={docHref(prev.slug)} className="prev">
                <small>Previous</small>
                {prev.title}
              </Link>
            ) : (
              <span />
            )}
            {next ? (
              <Link href={docHref(next.slug)} className="next">
                <small>Next</small>
                {next.title}
              </Link>
            ) : (
              <span />
            )}
          </nav>
        </article>
      </div>
    </Shell>
  );
}

/** A fenced block of code or terminal output, with an optional filename or label. */
export function Code({ title, children }: { title?: string; children: string }) {
  return (
    <figure className="codeblock">
      {title && <figcaption>{title}</figcaption>}
      <pre className="code">{children}</pre>
    </figure>
  );
}

/** A note the reader should not miss. `warn` is for things that cost money, data, or safety. */
export function Callout({ kind = "note", children }: { kind?: "note" | "warn"; children: ReactNode }) {
  return (
    <aside className={`callout ${kind}`} role="note">
      {children}
    </aside>
  );
}
