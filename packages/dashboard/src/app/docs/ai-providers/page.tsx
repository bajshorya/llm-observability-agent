import Link from "next/link";
import { Callout, Code, DocPage, docMetadata } from "../doc-page";

export const metadata = docMetadata("ai-providers");

export default function AiProviders() {
  return (
    <DocPage slug="ai-providers">
      <p>
        The AI is optional and the key is yours. It lives in your <code>.env</code> on your machine and is never
        sent to anyone but the provider it belongs to. You also set a daily cap, so a bad day cannot become a
        surprise bill.
      </p>

      <h2 id="providers">Choosing a provider</h2>
      <p>
        Set <code>LLM_PROVIDER</code> and, where needed, the matching key. <code>LLM_MODEL</code> overrides the
        default model.
      </p>
      <div className="tablewrap">
        <table>
          <thead>
            <tr><th><code>LLM_PROVIDER</code></th><th>Key</th><th>Default model</th><th>Notes</th></tr>
          </thead>
          <tbody>
            <tr><td><code>stub</code></td><td>none</td><td>none</td><td>The default. Deterministic and offline. It is the statistical baseline each stage is measured against, not a mock.</td></tr>
            <tr><td><code>gemini</code></td><td><code>GEMINI_API_KEY</code></td><td><code>gemini-3.5-flash</code></td><td>The most measured. Free tier, no card.</td></tr>
            <tr><td><code>nvidia</code></td><td><code>NVIDIA_API_KEY</code></td><td><code>nemotron-3.5-lightning-30b-a3b</code></td><td>Free developer tier. Good at matching commits, weaker at dismissing routine noise.</td></tr>
            <tr><td><code>openrouter</code></td><td><code>OPENROUTER_API_KEY</code></td><td>set <code>LLM_MODEL</code></td><td>Many models, including free <code>:free</code> variants. Not measured.</td></tr>
            <tr><td><code>ollama</code></td><td>none</td><td><code>llama3.1:8b</code></td><td>Runs on your machine at <code>OLLAMA_BASE_URL</code>. Free and private, but small local models were clearly weaker in testing.</td></tr>
          </tbody>
        </table>
      </div>
      <Callout kind="warn">
        <p>
          <strong>What a provider sees.</strong> The model is sent the evidence packet for a flagged window: the
          statistics plus a sample of raw log lines, and, for the later stages, commit messages and diffs. That
          goes to whichever provider you chose. With <code>ollama</code> it stays on your machine. You can read
          the exact packet first with <code>pnpm classify --preview &lt;id&gt;</code>.
        </p>
      </Callout>

      <h2 id="enable">Turning it on</h2>
      <p>
        <code>pnpm watch</code> on its own never calls a model. Each paid stage is a flag:
      </p>
      <Code title="terminal">{`pnpm watch                      # free: detection and alerts only
pnpm watch --classify           # also judge new anomalies
pnpm watch --llm --budget 15    # judge, match commits and diagnose, at most 15 requests a day`}</Code>
      <p>With Docker, set the same flags through <code>WATCH_ARGS</code> in <code>.env</code> and restart:</p>
      <Code title=".env">{`LLM_PROVIDER=gemini
GEMINI_API_KEY=your-key
WATCH_ARGS="--llm --budget 15"`}</Code>
      <Code title="terminal">{`docker compose up -d`}</Code>
      <p>
        You can also run any stage by hand and choose the provider for just that run, for example{" "}
        <code>pnpm classify --provider gemini</code>, <code>pnpm correlate</code> or <code>pnpm diagnose</code>.
      </p>

      <h2 id="budget">The daily budget</h2>
      <p>
        <code>--budget</code> caps model <strong>requests</strong> per UTC day across all stages. It is counted
        from the database, so a restart does not reset it. Stages run one anomaly at a time and re-read the day&apos;s
        spend between each, so the cap can only be overshot by the schema repairs of the last call (at most 2). A
        repair is a second request, charged like the first. The default of 15 leaves headroom under Gemini&apos;s
        free 20 a day. Local providers (the stub and Ollama) are not budgeted.
      </p>
      <p>
        The <Link href="/costs">Cost</Link> page shows where the budget went: requests, tokens, failures, and
        today&apos;s spend against each model&apos;s known free-tier cap.
      </p>

      <h2 id="failure">When a call fails</h2>
      <p>
        An anomaly that keeps failing a stage (a missing repository, a packet the model cannot answer) is passed
        over with exponential backoff, up to an hour, so it cannot block the ones behind it. Every call, failed or
        not, is recorded.
      </p>
      <p>
        <strong>There is no automatic fallback to a different model.</strong> It was tried and rejected: the
        NVIDIA default dismisses only 1 of 3 harmless windows as a classifier, so failing over to it paged
        someone on a routine deploy restart. If you want a second provider, you choose when.
      </p>

      <h2 id="limits">Provider quirks worth knowing</h2>
      <ul>
        <li>
          <strong>Gemini&apos;s free tier has two limits per model</strong>: 5 requests a minute and 20 a day. They
          produce similar 429 errors; the number in the message says which. For the per-minute one, the agent
          waits the delay the server asks for, once. For the daily one, set <code>LLM_MODEL</code> to another
          model, since quotas are per model.
        </li>
        <li>
          <strong>NVIDIA retires models without notice.</strong> A <code>410</code> means the model is gone. A{" "}
          <code>404</code> naming a &quot;Function&quot; means it is listed but not served to a free account. List what
          your key can reach at <code>https://integrate.api.nvidia.com/v1/models</code> before choosing another.
        </li>
        <li>
          <strong>Ollama&apos;s default model may not be installed.</strong> Run <code>ollama list</code> and set{" "}
          <code>LLM_MODEL</code> to one you have.
        </li>
      </ul>
      <p>
        Claude and OpenAI providers are planned. Until they are measured on the same test cases, they are not
        offered.
      </p>
    </DocPage>
  );
}
