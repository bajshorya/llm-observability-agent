/**
 * The homepage stylesheet stays loaded after you navigate from the homepage into
 * the app, so any rule in it that is not scoped under `.home` can restyle app and
 * docs pages. That happened: home.css defined `.spark { width: 100% }` and
 * `.spark .mark { opacity: 0 }`, which squeezed the anomaly list's text to one
 * word per line and hid its sparkline bars, but only after visiting `/` first.
 *
 * The rule this enforces: the first class in each home.css selector must not
 * also be a class the app or docs stylesheets use, unless the selector is
 * scoped under `.home`. Rename the homepage class instead (hspark, hnote...).
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const app = join(__dirname, "../app");
const read = (file: string) => readFileSync(join(app, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

function selectors(css: string): string[] {
  const out: string[] = [];
  for (const match of css.matchAll(/([^{}]+)\{/g)) {
    const text = match[1]!.trim();
    if (text.startsWith("@") || /^(from|to|\d+%)/.test(text)) continue;
    out.push(...text.split(",").map((part) => part.trim()));
  }
  return out;
}

const classesOf = (css: string) => new Set([...css.matchAll(/\.([A-Za-z_][\w-]*)/g)].map((m) => m[1]!));

describe("home.css is scoped", () => {
  const others = new Set([...classesOf(read("globals.css")), ...classesOf(read("docs/docs.css"))]);

  it("never defines an unscoped rule whose first class the app or docs also use", () => {
    const leaks = selectors(read("home.css")).filter((selector) => {
      if (selector.startsWith(".home")) return false;
      const first = /\.([A-Za-z_][\w-]*)/.exec(selector)?.[1];
      return first !== undefined && others.has(first);
    });
    expect(leaks).toEqual([]);
  });
});
