import { describe, expect, it } from "vitest";
import {
  candidateFromGithubJson,
  collectGithubCommits,
  githubCommitBySha,
  splitMessage,
  type GithubConfig,
} from "./github";

const sha = (n: number) => n.toString(16).padStart(40, "0");
const config: GithubConfig = { repo: "acme/orders", token: "secret-token", apiUrl: "https://gh.test" };

const detail = (n: number, extra: Record<string, unknown> = {}) => ({
  sha: sha(n),
  parents: [{ sha: sha(n - 1) }],
  commit: {
    message: "Fix price rounding\n\nUses cents everywhere.\n",
    author: { name: "Ada", date: "2026-12-01T10:00:00Z" },
  },
  files: [
    { filename: "src/price.ts", status: "modified", additions: 3, deletions: 1, patch: "@@ -1 +1 @@\n-a\n+b" },
    { filename: "logo.png", status: "modified", additions: 0, deletions: 0 },
  ],
  ...extra,
});

/** A fetch that serves a list and details by url, and records what was asked. */
function fakeFetch(routes: Record<string, { status?: number; body?: unknown; headers?: Record<string, string> }>) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const impl = (async (url: string, init?: RequestInit) => {
    calls.push({ url, headers: init?.headers as Record<string, string> });
    const key = Object.keys(routes).find((k) => url.includes(k));
    const route = key ? routes[key]! : { status: 404 };
    return new Response(JSON.stringify(route.body ?? {}), { status: route.status ?? 200, ...(route.headers ? { headers: route.headers } : {}) });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

describe("splitMessage", () => {
  it("splits like %s and %b", () => {
    expect(splitMessage("Subject\n\nBody line\nmore")).toEqual({ subject: "Subject", body: "Body line\nmore" });
    expect(splitMessage("Only subject\n")).toEqual({ subject: "Only subject", body: "" });
    expect(splitMessage("wrapped\nsubject\n\nbody")).toEqual({ subject: "wrapped subject", body: "body" });
  });
});

describe("candidateFromGithubJson", () => {
  it("maps a GitHub commit to the same shape git log produces", () => {
    const commit = candidateFromGithubJson(detail(2));
    expect(commit).toMatchObject({
      sha: sha(2),
      author: "Ada",
      subject: "Fix price rounding",
      body: "Uses cents everywhere.",
    });
    expect(commit.committedAt.toISOString()).toBe("2026-12-01T10:00:00.000Z");
    expect(commit.files).toEqual([
      { path: "src/price.ts", added: 3, deleted: 1 },
      { path: "logo.png", added: null, deleted: null }, // patchless and unchanged: binary
    ]);
    expect(commit.diff).toBe("diff --git a/src/price.ts b/src/price.ts\n--- a/src/price.ts\n+++ b/src/price.ts\n@@ -1 +1 @@\n-a\n+b");
  });

  it("clips oversized text instead of failing", () => {
    const commit = candidateFromGithubJson(
      detail(3, { commit: { message: `${"s".repeat(900)}\n\n${"b".repeat(9000)}`, author: { name: "n".repeat(500), date: "2026-12-01T10:00:00Z" } } }),
    );
    expect([commit.subject.length, commit.body.length, commit.author.length]).toEqual([500, 4000, 200]);
  });
});

describe("collectGithubCommits", () => {
  const window = { since: new Date("2026-11-29T00:00:00Z"), until: new Date("2026-12-01T00:00:00Z"), maxCommits: 2 };

  it("asks for the window, drops merges, caps the count, and fetches details newest first", async () => {
    const { impl, calls } = fakeFetch({
      "/commits?": {
        body: [
          { sha: sha(4), parents: [{ sha: sha(3) }, { sha: sha(2) }] }, // merge
          { sha: sha(3), parents: [{ sha: sha(2) }] },
          { sha: sha(2), parents: [{ sha: sha(1) }] },
          { sha: sha(1), parents: [] },
        ],
      },
      [`/commits/${sha(3)}`]: { body: detail(3) },
      [`/commits/${sha(2)}`]: { body: detail(2) },
    });
    const commits = await collectGithubCommits(window, config, impl);
    expect(commits.map((c) => c.sha)).toEqual([sha(3), sha(2)]);
    const list = new URL(calls[0]!.url);
    expect(list.pathname).toBe("/repos/acme/orders/commits");
    expect(list.searchParams.get("since")).toBe("2026-11-29T00:00:00.000Z");
    expect(list.searchParams.get("until")).toBe("2026-12-01T00:00:00.000Z");
    expect(calls[0]!.headers.Authorization).toBe("Bearer secret-token");
    expect(calls).toHaveLength(3); // one list, two details; the merge was never fetched
  });

  it("returns an empty list when nothing landed in the window", async () => {
    const { impl } = fakeFetch({ "/commits?": { body: [] } });
    expect(await collectGithubCommits(window, config, impl)).toEqual([]);
  });

  it("explains a 404 on the list, and a rate limit, without leaking the token", async () => {
    const missing = fakeFetch({ "/commits?": { status: 404 } });
    await expect(collectGithubCommits(window, config, missing.impl)).rejects.toThrow(/acme\/orders was not found/);

    const limited = fakeFetch({
      "/commits?": { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1796000000" } },
    });
    const error = await collectGithubCommits(window, { ...config, token: undefined }, limited.impl).catch((e: Error) => e);
    expect((error as Error).message).toMatch(/rate limit reached; resets at .*Set GITHUB_TOKEN/);

    const unauthorised = fakeFetch({ "/commits?": { status: 401 } });
    const rejected = await collectGithubCommits(window, config, unauthorised.impl).catch((e: Error) => e);
    expect((rejected as Error).message).toMatch(/rejected GITHUB_TOKEN/);
    expect((rejected as Error).message).not.toContain("secret-token");
  });
});

describe("githubCommitBySha", () => {
  it("returns the commit, and null for a sha GitHub does not know", async () => {
    const found = fakeFetch({ [`/commits/${sha(7)}`]: { body: detail(7) } });
    expect((await githubCommitBySha(sha(7), config, found.impl))?.sha).toBe(sha(7));

    for (const status of [404, 422]) {
      const gone = fakeFetch({ "/commits/": { status } });
      expect(await githubCommitBySha(sha(8), config, gone.impl)).toBeNull();
    }
  });
});
