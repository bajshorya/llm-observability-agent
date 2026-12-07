/**
 * Candidate commits from the GitHub REST API, for services whose repository is
 * not on this machine (the usual case for anyone running the backend in a
 * container, or next to an app deployed from CI).
 *
 * WHAT IT PRODUCES
 * The same `CandidateCommit` the local `git log` path produces, so everything
 * downstream (rendering, the correlator, grounding, diagnosis) is unchanged and
 * cannot tell the two apart. Selection is in `git.ts`: `GITHUB_REPO` set and no
 * explicit `--repo` means this module; otherwise local git.
 *
 * HOW IT DIFFERS FROM `git log`, STATED RATHER THAN HIDDEN
 *   - One list call, then one detail call per commit (the list has no files or
 *     patches), so a correlation costs up to 1 + maxCommits requests. With a
 *     token that is 5,000/hour; without one, 60/hour, which is a few
 *     correlations. Set GITHUB_TOKEN. Detail calls run five at a time.
 *   - Merge commits are dropped after fetching, as `--no-merges` does. A page of
 *     100 is requested because merges would otherwise eat into maxCommits.
 *   - GitHub omits `patch` for binary files and for very large diffs. Those
 *     files appear in the list with whatever counts GitHub gives (null for a
 *     patchless file with no changed lines, which is how binaries look) and no
 *     hunks. GitHub also caps a response at 300 files; the schema holds 200.
 *   - Text is clipped to the schema's limits instead of failing, because here
 *     the source is a third party and one 5,000-character commit body should
 *     not take down correlation. Local git keeps its loud failure.
 *   - The diff is rebuilt from per-file patches with `diff --git` headers. It
 *     is the same text a reader sees, not byte-identical to `git log -p`
 *     (no mode or index lines), so GitHub-sourced packets are not comparable
 *     to the golden captures. Nothing in the evals uses this path.
 *
 * Commit messages and patches are attacker-influenced exactly as with local
 * git; they flow into the same untrusted-evidence handling downstream.
 *
 * IMPURE: network. The mapping (`toCandidateCommit`, `splitMessage`) is pure.
 */

import { candidateCommitSchema, type CandidateCommit } from "@obs/shared";
import { z } from "zod";
import { env } from "../env";

export interface GithubConfig {
  /** `owner/name`. */
  repo: string;
  token?: string | undefined;
  /** No trailing slash. Override for GitHub Enterprise. */
  apiUrl: string;
}

export function githubConfigFromEnv(): GithubConfig {
  if (!env.GITHUB_REPO) throw new Error("GITHUB_REPO is not set");
  return {
    repo: env.GITHUB_REPO,
    token: env.GITHUB_TOKEN,
    apiUrl: (env.GITHUB_API_URL ?? "https://api.github.com").replace(/\/+$/, ""),
  };
}

type Fetch = typeof fetch;

const summarySchema = z.object({
  sha: z.string().regex(/^[0-9a-f]{40}$/),
  parents: z.array(z.object({ sha: z.string() })).default([]),
});
const summariesSchema = z.array(summarySchema);

const fileSchema = z.object({
  filename: z.string().min(1),
  status: z.string().default("modified"),
  additions: z.number().int().nonnegative().default(0),
  deletions: z.number().int().nonnegative().default(0),
  patch: z.string().optional(),
});

const detailSchema = summarySchema.extend({
  commit: z.object({
    message: z.string().default(""),
    author: z
      .object({ name: z.string().default(""), date: z.coerce.date() })
      .nullable(),
  }),
  files: z.array(fileSchema).default([]),
});
export type GithubCommitDetail = z.infer<typeof detailSchema>;

const clip = (text: string, max: number) => (text.length > max ? text.slice(0, max) : text);

/**
 * git's `%s` is the first paragraph with its newlines folded to spaces, and
 * `%b` is everything after it. Same split here.
 */
export function splitMessage(message: string): { subject: string; body: string } {
  const normalised = message.replace(/\r\n/g, "\n").trim();
  const blank = normalised.search(/\n\s*\n/);
  const first = blank === -1 ? normalised : normalised.slice(0, blank);
  const rest = blank === -1 ? "" : normalised.slice(blank).trim();
  return { subject: first.split("\n").join(" ").trim(), body: rest };
}

function renderDiff(files: GithubCommitDetail["files"]): string {
  return files
    .filter((f) => f.patch !== undefined && f.patch !== "")
    .map((f) => {
      const from = f.status === "added" ? "/dev/null" : `a/${f.filename}`;
      const to = f.status === "removed" ? "/dev/null" : `b/${f.filename}`;
      return `diff --git a/${f.filename} b/${f.filename}\n--- ${from}\n+++ ${to}\n${f.patch}`;
    })
    .join("\n");
}

export function toCandidateCommit(detail: GithubCommitDetail): CandidateCommit {
  const { subject, body } = splitMessage(detail.commit.message);
  return candidateCommitSchema.parse({
    sha: detail.sha,
    committedAt: detail.commit.author?.date ?? new Date(0),
    author: clip(detail.commit.author?.name ?? "", 200),
    subject: clip(subject, 500),
    body: clip(body, 4000),
    files: detail.files.slice(0, 200).map((f) => ({
      path: clip(f.filename, 400),
      // Binary files (no patch, nothing counted) get null, as numstat's "-" does.
      added: f.patch === undefined && f.additions + f.deletions === 0 ? null : f.additions,
      deleted: f.patch === undefined && f.additions + f.deletions === 0 ? null : f.deletions,
    })),
    diff: renderDiff(detail.files.slice(0, 200)),
  });
}

/** Validates a GitHub commit response, then maps it. The one entry point for raw JSON. */
export function candidateFromGithubJson(json: unknown): CandidateCommit {
  return toCandidateCommit(detailSchema.parse(json));
}

async function get(
  config: GithubConfig,
  path: string,
  fetchImpl: Fetch,
): Promise<{ status: number; json: unknown }> {
  const response = await fetchImpl(`${config.apiUrl}/repos/${config.repo}${path}`, {
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      // GitHub rejects requests with no User-Agent. Generic on purpose.
      "User-Agent": "obs-agent",
      ...(config.token ? { Authorization: `Bearer ${config.token}` } : {}),
    },
    signal: AbortSignal.timeout(20_000),
  });

  if (response.status === 401) {
    throw new Error("GitHub rejected GITHUB_TOKEN (401): it is wrong, expired or revoked.");
  }
  if (
    (response.status === 403 || response.status === 429) &&
    response.headers.get("x-ratelimit-remaining") === "0"
  ) {
    const reset = Number(response.headers.get("x-ratelimit-reset"));
    throw new Error(
      `GitHub API rate limit reached` +
        (reset ? `; resets at ${new Date(reset * 1000).toISOString()}` : "") +
        (config.token ? "." : ". Set GITHUB_TOKEN for 5,000 requests/hour instead of 60."),
    );
  }
  const json = response.status === 404 || response.status === 422 ? null : await response.json();
  if (!response.ok && response.status !== 404 && response.status !== 422) {
    throw new Error(`GitHub API answered ${response.status} for ${path.split("?")[0]}`);
  }
  return { status: response.status, json };
}

/** Up to `limit` non-merge commits in [since, until], newest first, with diffs. */
export async function collectGithubCommits(
  options: { since: Date; until: Date; maxCommits: number },
  config: GithubConfig = githubConfigFromEnv(),
  fetchImpl: Fetch = fetch,
): Promise<CandidateCommit[]> {
  const query = new URLSearchParams({
    since: options.since.toISOString(),
    until: options.until.toISOString(),
    per_page: "100",
  });
  const list = await get(config, `/commits?${query}`, fetchImpl);
  if (list.status === 404) {
    throw new Error(
      `GITHUB_REPO ${config.repo} was not found. GitHub also answers 404 for a private ` +
        `repository the token cannot read: check the name and that GITHUB_TOKEN has access.`,
    );
  }

  const shas = summariesSchema
    .parse(list.json)
    .filter((c) => c.parents.length <= 1)
    .slice(0, options.maxCommits)
    .map((c) => c.sha);

  const commits: CandidateCommit[] = [];
  for (let i = 0; i < shas.length; i += 5) {
    const batch = await Promise.all(shas.slice(i, i + 5).map((sha) => fetchDetail(sha, config, fetchImpl)));
    for (const commit of batch) if (commit) commits.push(commit);
  }
  return commits;
}

async function fetchDetail(sha: string, config: GithubConfig, fetchImpl: Fetch): Promise<CandidateCommit | null> {
  const { json } = await get(config, `/commits/${sha}`, fetchImpl);
  return json === null ? null : candidateFromGithubJson(json);
}

/** One commit with its diff, or null when GitHub does not know the sha. */
export async function githubCommitBySha(
  sha: string,
  config: GithubConfig = githubConfigFromEnv(),
  fetchImpl: Fetch = fetch,
): Promise<CandidateCommit | null> {
  return fetchDetail(sha, config, fetchImpl);
}
