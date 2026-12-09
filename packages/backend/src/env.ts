/**
 * Environment configuration, validated once at startup.
 *
 * WHAT THIS FILE DOES
 * Loads `.env`, validates every variable against a Zod schema, and exports the
 * parsed result as `env`. If anything is invalid the process exits immediately
 * with a per-field explanation, rather than failing mysteriously three layers
 * deep when something reads an undefined value.
 *
 * It also exports `REPO_ROOT`, resolved from this file's own location via
 * `import.meta.url` rather than from `process.cwd()`. That matters: it means the
 * database lands in the same place whether you run a command from the workspace
 * root or from inside a package.
 *
 * WHAT IT CONFIGURES
 *   PORT, HOST, DATABASE_URL     the ingestion API and its store
 *   INGEST_API_KEY               optional bearer key required by POST /ingest
 *   LLM_PROVIDER, LLM_MODEL      which model the agents call, and an override
 *   LLM_TEMPERATURE              sampling override, for repeatability runs
 *   GEMINI/NVIDIA/OPENROUTER key credentials, all optional
 *   OLLAMA_BASE_URL              local provider, no key needed
 *   TARGET_REPO_PATH             the repository Phase 3 correlates against
 *   GITHUB_REPO, GITHUB_TOKEN    correlate against GitHub instead (owner/name)
 *   CORRELATION_DIFFS            include hunks in the correlation packet
 *   LOG/ROLLUP_RETENTION_DAYS    how long raw logs and rollups are kept
 *
 * TWO DETAILS THAT MATTER MORE THAN THEY LOOK
 *
 * `optionalSecret` treats an empty string as absent. An unset key in a `.env`
 * file arrives as `""`, not as undefined, so without this every commented-out
 * placeholder would read as a configured-but-blank credential. This is what
 * makes `.env.example` copyable as-is.
 *
 * `LLM_PROVIDER` defaults to `stub`. The whole pipeline — detect, classify,
 * persist, report — therefore runs end to end for someone who has just cloned
 * the repo and has no API key at all, and the test suite needs no network.
 * Spending money is opt-in, never the default.
 *
 * Uses Node's built-in `process.loadEnvFile`, so there is no dotenv dependency.
 */

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

/** Repo root, resolved from this file rather than cwd, so the database lands
 *  in the same place whether you run from the workspace root or the package. */
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

// Node's built-in .env loader — no dotenv dependency needed.
try {
  process.loadEnvFile(resolve(REPO_ROOT, ".env"));
} catch {
  // No .env file yet. Defaults below cover local development.
}

/**
 * An unset key in `.env` arrives as `""`, not as undefined. Treating the empty
 * string as "not provided" is what makes `.env.example` copyable as-is: the
 * commented-out placeholders stay empty until you actually have a key.
 */
const optionalSecret = z
  .string()
  .trim()
  .optional()
  .transform((value) => (value ? value : undefined));

/**
 * A number from the environment where an EMPTY value means "use the default".
 * `z.coerce.number()` alone reads `""` as 0, so `PORT=` crashed start-up and
 * `LOG_RETENTION_DAYS=` silently meant "keep forever" — the opposite of what
 * `.env.example` promises an empty line does.
 */
const blankAsUnset = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? undefined : value;
const envNumber = <T extends z.ZodType>(schema: T) => z.preprocess(blankAsUnset, schema);

export const llmProviderNames = [
  "gemini",
  "nvidia",
  "openrouter",
  "ollama",
  "stub",
] as const;
export type LlmProviderName = (typeof llmProviderNames)[number];

const envSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  /**
   * `self-host` (the default): one install, one owner, and every row belongs
   * to project 1. `cloud` is the hosted multi-user mode, where accounts and a
   * per-project ingest key decide the project; it is refused below until those
   * exist. Scripts that start a backend pin `self-host` on the command line,
   * so a cloud setting in a developer's .env never reaches a golden capture.
   */
  DEPLOY_MODE: z.enum(["self-host", "cloud"]).default("self-host"),
  PORT: envNumber(z.coerce.number().int().min(1).max(65535).default(4000)),
  /**
   * Interface the ingest server listens on. Loopback by default: with no
   * INGEST_API_KEY, listening everywhere let anyone on the same network write
   * logs — which is to say, write into the models' prompts. A deployment sets
   * HOST=0.0.0.0 (a container must) and an INGEST_API_KEY with it.
   */
  HOST: z.string().trim().min(1).default("127.0.0.1"),
  /** `file:` prefix is optional and stripped by the db client. */
  DATABASE_URL: z.string().min(1).default("file:./data/dev.db"),
  /**
   * When set, `POST /ingest` requires `Authorization: Bearer <key>`. Unset,
   * ingest is open — fine on a laptop, not on a reachable host. The generator
   * and `@obs/client` send it. See routes/auth.ts.
   */
  INGEST_API_KEY: optionalSecret,

  /**
   * Which provider the agents call. Defaults to `stub` so the whole pipeline
   * runs — and the tests pass — with no API key and no network access.
   */
  LLM_PROVIDER: z.enum(llmProviderNames).default("stub"),
  /** Overrides the provider's default model. See src/llm/config.ts. */
  LLM_MODEL: optionalSecret,
  /**
   * Overrides `llmConfig.temperature`. Exists so the eval's own repeatability
   * can be measured — running the same stored packets at 0 and at the default
   * answers whether a score moves on its own, which nothing else can.
   */
  LLM_TEMPERATURE: envNumber(z.coerce.number().min(0).max(2).optional()),
  GEMINI_API_KEY: optionalSecret,
  NVIDIA_API_KEY: optionalSecret,
  OPENROUTER_API_KEY: optionalSecret,
  OLLAMA_BASE_URL: z.string().default("http://localhost:11434"),

  /**
   * The repository Phase 3 correlates anomalies against. Relative paths
   * resolve from the repo root, not cwd, for the same reason DATABASE_URL
   * does.
   *
   * Defaults to the generated fixture, which is the repository the injected
   * bugs actually come from — `bash scripts/build-fixture-repo.sh` builds it.
   * Point this at a real checkout to correlate against real history.
   */
  TARGET_REPO_PATH: z.string().default("./fixtures/orders-api"),
  /**
   * Correlate against a GitHub repository instead of a local checkout:
   * `owner/name`. Used when set and no `--repo` is given. `GITHUB_TOKEN` is
   * read-only (contents) and needed for private repos and for a usable rate
   * limit. `GITHUB_API_URL` is for GitHub Enterprise.
   */
  GITHUB_REPO: optionalSecret.pipe(
    z
      .string()
      .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, "must look like owner/name")
      .optional(),
  ),
  GITHUB_TOKEN: optionalSecret,
  GITHUB_API_URL: optionalSecret.pipe(z.url().optional()),

  /**
   * Alerting. Both optional; with neither set, `pnpm alert` and `pnpm watch`
   * print alerts to stdout instead of sending them, so the loop is observable
   * before any webhook exists.
   *
   *   SLACK_WEBHOOK_URL   a Slack incoming-webhook URL
   *   DISCORD_WEBHOOK_URL a Discord channel webhook
   *   RESEND_API_KEY + EMAIL_FROM + EMAIL_TO   email through Resend
   *   ALERT_WEBHOOK_URL   any endpoint that accepts a JSON POST (PagerDuty
   *                       Events, a Discord bridge, your own service)
   */
  SLACK_WEBHOOK_URL: optionalSecret.pipe(z.url().optional()),
  ALERT_WEBHOOK_URL: optionalSecret.pipe(z.url().optional()),
  /** Signs ALERT_WEBHOOK_URL requests (X-Obs-Signature). Unsigned when unset. */
  ALERT_WEBHOOK_SECRET: optionalSecret,
  DISCORD_WEBHOOK_URL: optionalSecret.pipe(z.url().optional()),
  /** Email through Resend: all three must be set. EMAIL_TO is comma-separated. */
  RESEND_API_KEY: optionalSecret,
  EMAIL_FROM: optionalSecret,
  EMAIL_TO: optionalSecret.pipe(
    z
      .string()
      .transform((value) => value.split(",").map((address) => address.trim()).filter(Boolean))
      .pipe(z.array(z.email()).min(1).max(10))
      .optional(),
  ),
  /**
   * The lowest Tier 2 severity that pages. `high` by default: a medium
   * incident is worth seeing on the dashboard, not worth waking someone for.
   * Silence alerts ignore this — no model has rated them.
   */
  ALERT_MIN_SEVERITY: z.enum(["low", "medium", "high", "critical"]).default("high"),
  /** Where alert links point. */
  DASHBOARD_URL: z.string().default("http://localhost:3000"),

  /**
   * Retention, in days (db/retention.ts). Raw logs are the bulk of the
   * database and the pipeline reads only the last few hours of them; rollups
   * are small and feed the charts. 0 keeps forever. `pnpm watch` applies
   * these hourly; `pnpm retention` once.
   */
  LOG_RETENTION_DAYS: envNumber(z.coerce.number().min(0).default(14)),
  ROLLUP_RETENTION_DAYS: envNumber(z.coerce.number().min(0).default(90)),

  /**
   * Include unified diffs in the correlation packet. Off by default.
   *
   * Measured on three models, and the default is off because the DEFAULT MODEL
   * is one of the two it hurts:
   *
   *   gemini-3.5-flash   6/6 without hunks, regresses to 1/2 attribution with
   *   gemini-2.5-flash   2/4 declining without, 4/4 with
   *   llama3.2 (3B)      2/2 attribution without, 0/2 with
   *
   * `gemini-3.5-flash`'s regression reproduced across two separate captures
   * with the same reasoning both times: shown the limiter's code, it concludes
   * the limiter is working as designed and declines. That reading is not
   * unreasonable — the code IS correct, and the defect is in the constants it
   * shipped with — which is precisely why more evidence does not help here.
   *
   * Turn it on only for a model you have measured yourself.
   * `DOCUMENTATION-EVALS.md` §14.
   */
  CORRELATION_DIFFS: z
    .enum(["0", "1", "true", "false"])
    .default("0")
    .transform((v) => v === "1" || v === "true"),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error("Invalid environment configuration:");
  console.error(parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n"));
  process.exit(1);
}

if (parsed.data.DEPLOY_MODE === "cloud") {
  // Hosting several users needs sign-in and per-project keys first; running
  // "cloud" without them would put every tenant's logs in one project.
  console.error("DEPLOY_MODE=cloud is not available yet. Unset it to run self-hosted.");
  process.exit(1);
}

export const env = parsed.data;
