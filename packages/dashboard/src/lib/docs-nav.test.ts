import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DOCS, DOC_GROUPS, docBySlug, docHref, docsByGroup, neighbours } from "./docs-nav";

const appDir = join(__dirname, "..", "app");

describe("the docs list", () => {
  it("has unique slugs and addresses, and every entry has a page file", () => {
    expect(new Set(DOCS.map((d) => d.slug)).size).toBe(DOCS.length);
    expect(new Set(DOCS.map((d) => docHref(d.slug))).size).toBe(DOCS.length);
    for (const doc of DOCS) {
      const file = doc.slug === "quickstart" ? "docs/page.tsx" : `docs/${doc.slug}/page.tsx`;
      expect(existsSync(join(appDir, file)), `${doc.slug} has no ${file}`).toBe(true);
    }
  });

  it("keeps each group contiguous and in the declared order", () => {
    const seen = DOCS.map((d) => d.group).filter((g, i, all) => all.indexOf(g) === i);
    expect(seen).toEqual(DOC_GROUPS.filter((g) => DOCS.some((d) => d.group === g)));
    expect(docsByGroup().flatMap((g) => g.entries.map((e) => e.slug))).toEqual(DOCS.map((d) => d.slug));
  });

  it("starts at the quickstart, which lives at /docs", () => {
    expect(DOCS[0]!.slug).toBe("quickstart");
    expect(docHref("quickstart")).toBe("/docs");
    expect(docHref("alerts")).toBe("/docs/alerts");
  });

  it("links neighbours in order, with nothing before the first or after the last", () => {
    expect(neighbours(DOCS[0]!.slug).prev).toBeNull();
    expect(neighbours(DOCS.at(-1)!.slug).next).toBeNull();
    expect(neighbours("integrations")).toEqual({ prev: docBySlug("sending-logs"), next: docBySlug("how-it-works") });
  });

  it("refuses an unknown slug rather than rendering a page with no place in the list", () => {
    expect(() => docBySlug("nope")).toThrow();
    expect(() => neighbours("nope")).toThrow();
  });
});
