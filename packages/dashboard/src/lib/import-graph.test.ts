/**
 * The dashboard must never load the backend's writable side.
 *
 * `backend/src/db/client.ts` opens (and migrates) a read-write connection on
 * import; `llm/` holds the providers that spend quota; `env.ts` validates the
 * whole backend config and exits the process on a bad variable. The anomaly
 * page once reached all three through `classification/classify.ts`. This walks
 * the static import graph from every file under `src/` (relative, `@/` and
 * `@obs/backend/...` specifiers) and fails if any of them is reachable.
 *
 * shortcut: regex-parses import/export-from/dynamic-import specifiers rather
 * than using the TypeScript parser; upgrade if a specifier form slips past it.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = resolve(__dirname, "..");
const BACKEND_SRC = resolve(SRC, "../../backend/src");

const FORBIDDEN = [
  join(BACKEND_SRC, "db/client.ts"),
  join(BACKEND_SRC, "llm/index.ts"),
  join(BACKEND_SRC, "llm/providers"),
  join(BACKEND_SRC, "env.ts"),
];

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return walk(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

function resolveFile(base: string): string | null {
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  // `./x.js` written for ESM resolution of a `.ts` source.
  const stripped = base.replace(/\.js$/, "");
  return stripped !== base ? resolveFile(stripped) : null;
}

function specifiers(source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const pattern = /(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g;
  return [...code.matchAll(pattern)].map((match) => match[1]!);
}

function target(from: string, spec: string): string | null {
  if (spec.startsWith(".")) return resolveFile(resolve(dirname(from), spec));
  if (spec.startsWith("@/")) return resolveFile(join(SRC, spec.slice(2)));
  if (spec.startsWith("@obs/backend/")) return resolveFile(join(BACKEND_SRC, "..", spec.slice("@obs/backend/".length)));
  return null; // packages outside the workspace's own source
}

/** Every reachable file, mapped to the file that first imported it (for the failure message). */
function reachable(entries: string[]): Map<string, string> {
  const parent = new Map<string, string>(entries.map((entry) => [entry, ""]));
  const queue = [...entries];
  while (queue.length > 0) {
    const file = queue.pop()!;
    for (const spec of specifiers(readFileSync(file, "utf8"))) {
      const next = target(file, spec);
      if (next && !parent.has(next)) {
        parent.set(next, file);
        queue.push(next);
      }
    }
  }
  return parent;
}

function chain(parent: Map<string, string>, file: string): string {
  const path: string[] = [];
  for (let at = file; at; at = parent.get(at) ?? "") path.unshift(relative(resolve(SRC, "../.."), at));
  return path.join(" -> ");
}

describe("dashboard import graph", () => {
  const graph = reachable(walk(SRC));

  it("follows imports into the backend (the walker is not vacuous)", () => {
    expect(graph.has(join(BACKEND_SRC, "classification/evidence.ts"))).toBe(true);
    expect(graph.has(join(BACKEND_SRC, "db/schema.ts"))).toBe(true);
  });

  it("never reaches the backend's writable client, the LLM providers, or env.ts", () => {
    const hits = [...graph.keys()].filter((file) =>
      FORBIDDEN.some((bad) => file === bad || file.startsWith(`${bad}/`)),
    );
    expect(hits.map((file) => chain(graph, file))).toEqual([]);
  });
});
