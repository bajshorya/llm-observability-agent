/**
 * The documentation's table of contents, in reading order. Pure: the sidebar,
 * the previous/next links and the tests all read this one list.
 *
 * A page is added by writing `app/docs/<slug>/page.tsx` and one entry here;
 * the test fails if an entry has no page, or if two share a slug or address.
 * The Quickstart is the exception on the filesystem: it IS `app/docs/page.tsx`.
 */

export const DOC_GROUPS = ["Start", "Send data", "Understand it", "Run it", "Reference"] as const;
export type DocGroup = (typeof DOC_GROUPS)[number];

export interface DocEntry {
  slug: string;
  group: DocGroup;
  title: string;
  /** One sentence, shown under the page title and as its description. */
  summary: string;
}

export const DOCS: DocEntry[] = [
  { slug: "quickstart", group: "Start", title: "Quickstart", summary: "From a fresh clone to your first log on the dashboard, in about ten minutes." },
  { slug: "sending-logs", group: "Send data", title: "The log API", summary: "What to POST, what is accepted, what is refused, and what each status code means." },
  { slug: "integrations", group: "Send data", title: "Integrations", summary: "OpenTelemetry, the Node and Python clients, pino, winston, and deploy markers." },
  { slug: "how-it-works", group: "Understand it", title: "How detection works", summary: "The three stages, the exact thresholds, and what each stage can and cannot see." },
  { slug: "ai-providers", group: "Understand it", title: "AI providers and budget", summary: "Choosing a model, keeping the key yours, and capping what it can spend." },
  { slug: "commits", group: "Understand it", title: "Commits and deploys", summary: "How an incident is matched to a commit, from a local checkout or from GitHub." },
  { slug: "alerts", group: "Run it", title: "Alerts", summary: "What pages you, where it goes, and how to verify a signed webhook." },
  { slug: "coding-agents", group: "Run it", title: "Coding agents (MCP)", summary: "Let Claude Code, Cursor or any MCP client ask what broke." },
  { slug: "deployment", group: "Run it", title: "Deployment", summary: "Docker, the three processes, data, backups, retention, and where it stops scaling." },
  { slug: "security", group: "Run it", title: "Security", summary: "The threat model, what is in place, and what is deliberately not solved." },
  { slug: "configuration", group: "Reference", title: "Configuration", summary: "Every environment variable, its default, and what it changes." },
  { slug: "troubleshooting", group: "Reference", title: "Troubleshooting", summary: "The problems people actually hit, and the fix for each." },
];

/** The Quickstart lives at /docs; every other page at /docs/<slug>. */
export function docHref(slug: string): string {
  return slug === "quickstart" ? "/docs" : `/docs/${slug}`;
}

export function docBySlug(slug: string): DocEntry {
  const entry = DOCS.find((doc) => doc.slug === slug);
  if (!entry) throw new Error(`No docs page called "${slug}"`);
  return entry;
}

export function neighbours(slug: string): { prev: DocEntry | null; next: DocEntry | null } {
  const index = DOCS.findIndex((doc) => doc.slug === slug);
  if (index === -1) throw new Error(`No docs page called "${slug}"`);
  return { prev: DOCS[index - 1] ?? null, next: DOCS[index + 1] ?? null };
}

export function docsByGroup(): Array<{ group: DocGroup; entries: DocEntry[] }> {
  return DOC_GROUPS.map((group) => ({ group, entries: DOCS.filter((doc) => doc.group === group) }));
}
