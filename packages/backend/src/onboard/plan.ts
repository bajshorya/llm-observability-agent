/**
 * From the wizard's answers to the settings it writes. Pure, so every mapping
 * is tested and the wizard itself is only prompts.
 */

import { randomBytes } from "node:crypto";

export const PROVIDERS = ["stub", "gemini", "nvidia", "openrouter", "ollama"] as const;
export type Provider = (typeof PROVIDERS)[number];
export const ALERT_CHANNELS = ["none", "slack", "discord", "webhook", "email"] as const;
export type AlertChoice = (typeof ALERT_CHANNELS)[number];

export const KEY_VARIABLE: Record<Provider, string | null> = {
  stub: null,
  ollama: null,
  gemini: "GEMINI_API_KEY",
  nvidia: "NVIDIA_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
};

export type RepoChoice =
  | { kind: "none" }
  | { kind: "github"; repo: string; token?: string }
  | { kind: "local"; path: string };

export interface Answers {
  provider: Provider;
  /** Left undefined to keep whatever is already in the file. */
  aiKey?: string;
  budget?: number;
  alert: AlertChoice;
  alertUrl?: string;
  email?: { apiKey: string; from: string; to: string };
  repo: RepoChoice;
  exposed: boolean;
}

export const generateSecret = (): string => randomBytes(24).toString("base64url");

export function planUpdates(a: Answers, makeSecret: () => string = generateSecret): Record<string, string> {
  const u: Record<string, string> = { LLM_PROVIDER: a.provider };

  const keyVariable = KEY_VARIABLE[a.provider];
  if (keyVariable && a.aiKey) u[keyVariable] = a.aiKey;
  // The budget is what makes "turn on the AI" safe, so it always travels with it.
  if (a.provider !== "stub") u["WATCH_ARGS"] = `--llm --budget ${a.budget ?? 15}`;
  else u["WATCH_ARGS"] = "";

  if (a.alert === "slack" && a.alertUrl) u["SLACK_WEBHOOK_URL"] = a.alertUrl;
  if (a.alert === "discord" && a.alertUrl) u["DISCORD_WEBHOOK_URL"] = a.alertUrl;
  if (a.alert === "webhook" && a.alertUrl) u["ALERT_WEBHOOK_URL"] = a.alertUrl;
  if (a.alert === "email" && a.email) {
    u["RESEND_API_KEY"] = a.email.apiKey;
    u["EMAIL_FROM"] = a.email.from;
    u["EMAIL_TO"] = a.email.to;
  }

  if (a.repo.kind === "github") {
    u["GITHUB_REPO"] = a.repo.repo;
    if (a.repo.token) u["GITHUB_TOKEN"] = a.repo.token;
  } else if (a.repo.kind === "local") {
    u["TARGET_REPO_PATH"] = a.repo.path;
  }

  if (a.exposed) {
    u["INGEST_API_KEY"] = makeSecret();
    u["DASHBOARD_PASSWORD"] = makeSecret();
  }
  return u;
}

/** Names only, never values: the summary must be safe to paste into a chat. */
export const changedKeys = (updates: Readonly<Record<string, string>>): string[] => Object.keys(updates);

export const isGithubRepo = (value: string): boolean => /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value);

export function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

export const isEmail = (value: string): boolean => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
