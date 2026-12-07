/**
 * The product page: what this is, why believe it, and how to connect an app.
 * The dashboard proper lives under /anomalies, /services and /costs.
 *
 * Server-rendered and read-only like every page here, with no client
 * JavaScript: the connect tabs are radio inputs and CSS. The one live part is
 * the strip under the hero, which reads this instance's own database (and says
 * so plainly when there is none yet).
 *
 * Every number on the page is either read from the database or taken from the
 * README's "Measured" tables, which come from eval runs against pinned cases.
 * The replay in the hero is labelled as an example from the built-in demo.
 */

import Link from "next/link";
import type { CSSProperties } from "react";
import { NoDatabaseError } from "@/lib/db";
import { formatAge } from "@/lib/format";
import { sendSnippets } from "@/lib/first-run";
import { PRODUCT_NAME, REPO_URL } from "@/lib/product";
import { getFunnel, getIngestStatus } from "@/lib/queries";
import { Mark, SiteNav } from "./shell";
import "./home.css";

export const dynamic = "force-dynamic";

type Instance =
  | { kind: "no-database" }
  | { kind: "no-logs" }
  | { kind: "live"; services: number; anomalies: number; real: number; lastLogAt: Date };

async function readInstance(now: Date): Promise<Instance> {
  try {
    const [services, funnel] = await Promise.all([getIngestStatus(now), getFunnel()]);
    if (services.length === 0) return { kind: "no-logs" };
    return {
      kind: "live",
      services: services.length,
      anomalies: funnel.anomalies,
      real: funnel.realIncidents,
      lastLogAt: services[0]!.lastLogAt, // newest first
    };
  } catch (error) {
    if (error instanceof NoDatabaseError) return { kind: "no-database" };
    throw error;
  }
}

const step = (i: number) => ({ "--i": i }) as CSSProperties;

function Replay() {
  return (
    <figure className="replay" aria-label="Example: ordinary request logs, then a repeated TypeError. The agent flags the window, judges it a real, high-severity incident, and names commit 0c701a0.">
      <div className="bar">
        <span>orders-api</span>
        <span>last 5 minutes</span>
      </div>
      <ol>
        <li style={step(0)}><span className="t">18:58:41</span><span className="lv">info</span><span className="msg">GET /orders/2181 200 38ms</span></li>
        <li style={step(1)}><span className="t">18:58:52</span><span className="lv">info</span><span className="msg">POST /orders 201 64ms</span></li>
        <li style={step(2)}><span className="t">18:59:03</span><span className="lv">info</span><span className="msg">GET /orders/2204 200 41ms</span></li>
        <li className="err" style={step(3)}><span className="t">19:00:14</span><span className="lv">error</span><span className="msg">TypeError: Cannot read properties of null (reading &apos;toFixed&apos;)</span></li>
        <li className="err" style={step(4)}><span className="t">19:00:14</span><span className="lv">error</span><span className="msg">TypeError: Cannot read properties of null (reading &apos;toFixed&apos;)</span></li>
        <li className="err" style={step(5)}><span className="t">19:00:15</span><span className="lv">error</span><span className="msg">POST /orders 500 12ms</span></li>
      </ol>
      <div className="verdict">
        <div style={step(0)}>
          <b>Spotted</b>
          <span>A new error that was not in the last hour. Error rate went from 0.2% to 31%.</span>
        </div>
        <div style={step(1)}>
          <b>Judged</b>
          <span><span className="sev">Real incident, high.</span> A new failure that starts all at once is not routine noise.</span>
        </div>
        <div style={step(2)}>
          <b>Explained</b>
          <span>Most likely commit: <code>0c701a0</code> feat(pricing): show the promotional total on order responses. Suggested fix: handle a null price before formatting it.</span>
        </div>
      </div>
      <figcaption>An example from the built-in demo, not your data.</figcaption>
    </figure>
  );
}

function InstanceStrip({ instance, now }: { instance: Instance; now: Date }) {
  if (instance.kind === "live") {
    return (
      <section className="instance" aria-label="This instance">
        <div className="inner">
          <p>
            <span className="dot on" aria-hidden="true" />
            This instance is receiving logs
          </p>
          <div className="nums">
            <span><b>{instance.services}</b>{instance.services === 1 ? "service" : "services"}</span>
            <span><b>{instance.anomalies}</b>{instance.anomalies === 1 ? "anomaly" : "anomalies"} raised</span>
            <span><b>{instance.real}</b>real {instance.real === 1 ? "incident" : "incidents"}</span>
            <span>last log {formatAge(instance.lastLogAt, now)}</span>
          </div>
          <Link className="go" href="/anomalies">Open the dashboard</Link>
        </div>
      </section>
    );
  }
  return (
    <section className="instance" aria-label="This instance">
      <div className="inner">
        <p>
          <span className="dot" aria-hidden="true" />
          {instance.kind === "no-database"
            ? "No database yet. Start the backend and this strip will show your instance."
            : "The backend is running but has received no logs yet."}
        </p>
        <Link className="go" href="/#connect">Connect your app</Link>
      </div>
    </section>
  );
}

export default async function Home() {
  const now = new Date();
  const instance = await readInstance(now);
  const snippets = sendSnippets({ now, hasKey: Boolean(process.env["INGEST_API_KEY"]?.trim()) });

  return (
    <>
      <SiteNav active="home" />
      <div className="home">
        <section className="hero">
          <div className="inner">
            <div>
              <h1>Know which log spikes are real, and which commit caused them.</h1>
              <p className="sub">
                Plain statistics watch your logs for free. When something looks off, an AI reads only
                that window, decides whether it is a real incident or routine noise, and points at the
                commit most likely responsible. You get one message, and only when it matters.
              </p>
              <div className="cta">
                <Link className="btn primary" href="/anomalies">Open the dashboard</Link>
                <Link className="btn" href="/#connect">Connect your app</Link>
              </div>
              <p className="fine">Self-hosted and open source. Your logs and API keys stay on your machine.</p>
            </div>
            <Replay />
          </div>
        </section>

        <InstanceStrip instance={instance} now={now} />

        <section id="how">
          <div className="inner">
            <h2>Most spikes are not incidents. This is built around that.</h2>
            <p className="lede">
              A deploy restart and a real outage look alike to a threshold. So the cheap check only
              raises a hand, and the expensive one only runs when a hand is raised.
            </p>
            <ol className="flow">
              <li>
                <h3>Spot</h3>
                <p className="when">Every 30 seconds. Free.</p>
                <p>
                  Statistics compare each service&apos;s last five minutes with the hour before: error
                  rate, latency, new error messages, and services that go silent. No AI is involved, so
                  most minutes end here.
                </p>
              </li>
              <li>
                <h3>Judge</h3>
                <p className="when">Only flagged windows. Uses your AI key.</p>
                <p>
                  A model reads the actual log lines and answers one question: real incident, or
                  routine, like a restart or a nightly batch? Routine windows are dismissed and never
                  page you.
                </p>
              </li>
              <li>
                <h3>Explain</h3>
                <p className="when">Only real incidents.</p>
                <p>
                  It looks at your recent git commits and names the likely cause, or says plainly that
                  none fits. Then it reads that commit&apos;s diff and suggests a fix. A person applies
                  it. The tool never does.
                </p>
              </li>
            </ol>
          </div>
        </section>

        <section id="proof">
          <div className="inner">
            <h2>Measured against the obvious alternative</h2>
            <p className="lede">
              Each tier is scored against the simple version of itself, on test cases captured from
              real pipeline runs.
            </p>
            <table className="proof">
              <thead>
                <tr>
                  <th>What was tested</th>
                  <th>Without the AI</th>
                  <th>With it</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Harmless windows dismissed<small>a deploy restart, a nightly batch, a rate-limit storm</small></td>
                  <td className="num">0 of 3</td>
                  <td className="num with">3 of 3</td>
                </tr>
                <tr>
                  <td>Real incidents confirmed</td>
                  <td className="num">2 of 3</td>
                  <td className="num with">3 of 3</td>
                </tr>
                <tr>
                  <td>Right commit named<small>compared with blaming the newest commit</small></td>
                  <td className="num">0 of 2</td>
                  <td className="num with">2 of 2</td>
                </tr>
                <tr>
                  <td>Correctly said &ldquo;no commit caused this&rdquo;<small>the cases where blaming anything is wrong</small></td>
                  <td className="num">0 of 4</td>
                  <td className="num with">4 of 4</td>
                </tr>
              </tbody>
            </table>
            <p className="footnote">
              Scored with Gemini on synthetic but realistic traffic. The sets are small, so read this as
              evidence that the design works, not a promise about your logs. The cases and the scoring
              code are in the repository, and the prompts were never tuned against them.
            </p>
          </div>
        </section>

        <section id="connect">
          <div className="inner">
            <h2>Connect your app in a few minutes</h2>
            <p className="lede">
              You run it yourself. Nothing is sent to us, and the AI is optional. The{" "}
              <Link href="/docs">documentation</Link> has the full guide.
            </p>
            <ol className="steps">
              <li>
                <h3>Run it</h3>
                <p>You need Docker, or Node 24 and pnpm. This starts the backend, the detection loop and this dashboard.</p>
                <pre className="code">{`git clone ${REPO_URL}
cd llm-observability-agent
cp .env.example .env
docker compose up`}</pre>
                <p className="note">The backend listens on localhost:4000 and this dashboard on localhost:3000. Before you expose either, set <code>INGEST_API_KEY</code> and <code>DASHBOARD_PASSWORD</code> in <code>.env</code> and put HTTPS in front.</p>
              </li>
              <li>
                <h3>Send it your logs</h3>
                <p>Pick whichever fits your app. OpenTelemetry needs no code change.</p>
                <div className="tabs">
                  <input type="radio" name="send" id="t-otel" defaultChecked />
                  <label htmlFor="t-otel">OpenTelemetry</label>
                  <input type="radio" name="send" id="t-node" />
                  <label htmlFor="t-node">Node.js</label>
                  <input type="radio" name="send" id="t-curl" />
                  <label htmlFor="t-curl">Any language</label>
                  <div className="panel p-otel"><pre className="code">{snippets.otlp}</pre></div>
                  <div className="panel p-node"><pre className="code">{snippets.node}</pre></div>
                  <div className="panel p-curl"><pre className="code">{snippets.curl}</pre></div>
                </div>
                <p className="note">
                  The Node client is not on npm yet, so use it from this repository, or send with
                  OpenTelemetry or plain HTTP. Once a log arrives, the strip under the headline above
                  fills in.
                </p>
              </li>
              <li>
                <h3>Turn on the AI (optional)</h3>
                <p>Without it you still get detection and the dashboard. With it, flagged windows get judged. You set a daily limit, so a bad day cannot become a surprise bill.</p>
                <pre className="code">{`# in .env
LLM_PROVIDER=gemini
GEMINI_API_KEY=your-key
WATCH_ARGS="--llm --budget 15"

docker compose up -d`}</pre>
              </li>
            </ol>
          </div>
        </section>

        <section id="models">
          <div className="inner">
            <h2>Bring your own AI</h2>
            <p className="lede">
              The key is yours and stays in your <code>.env</code>. When the AI is on, the log lines
              from flagged windows go to the provider you chose. Pick Ollama and they never leave your machine.
            </p>
            <table className="plain">
              <thead>
                <tr><th>Provider</th><th>What you provide</th><th>What to know</th></tr>
              </thead>
              <tbody>
                <tr><td>Statistics only</td><td>Nothing</td><td>The default. Free. The judging step uses a simple rule so you can see what statistics alone conclude.</td></tr>
                <tr><td>Gemini</td><td>Your Google AI key</td><td>Free tier, then pay per use. The one we have measured most.</td></tr>
                <tr><td>NVIDIA</td><td>Your NVIDIA key</td><td>Free tier. Good at naming commits, weaker at dismissing routine noise.</td></tr>
                <tr><td>OpenRouter</td><td>Your OpenRouter key</td><td>Pay per use, many models. We have not measured it.</td></tr>
                <tr><td>Ollama</td><td>Nothing</td><td>Runs on your machine, free and private. Small local models were noticeably weaker in our tests.</td></tr>
              </tbody>
            </table>
            <p className="footnote">Claude and OpenAI providers are planned. There is no automatic fallback to a weaker model, because that once paged on a harmless restart.</p>
          </div>
        </section>

        <section id="alerts">
          <div className="inner split">
            <div>
              <h2>Alerts that mean something</h2>
              <p>
                It pages you for three things only: a real incident above the severity you set, a
                service that has gone silent, and log text that looks like an attempt to trick the AI.
                A raw spike never pages.
              </p>
              <p>Send them to Slack, Discord, email, or a signed webhook. Log text is escaped for each, because logs can contain anything.</p>
            </div>
            <div>
              <h2>Ask your coding agent</h2>
              <p>
                Connect Claude Code, Cursor or any MCP client and ask what broke and which commit
                did it. It has three read-only tools: list incidents, get one incident, and get costs.
              </p>
              <pre className="code">{`claude mcp add obs-agent -- \\
  pnpm --silent --dir /path/to/repo mcp`}</pre>
            </div>
          </div>
        </section>

        <section id="limits">
          <div className="inner">
            <h2>What it will not do</h2>
            <p className="lede">Written down, so you can hold it to them.</p>
            <ul className="never">
              <li><b>Apply a fix.</b> It suggests one and shows its reasoning. A person decides. Nothing in the code can change your repository.</li>
              <li><b>Spend your AI quota from a button.</b> The dashboard is read-only, and the database connection itself is read-only.</li>
              <li><b>Page you on a raw spike.</b> That is the noisy system this replaces.</li>
              <li><b>Trust your logs as instructions.</b> Log text is treated as untrusted. Lines that try to tell the AI what to conclude are flagged, and the flag does not depend on the model.</li>
              <li><b>Read your whole log history.</b> The AI sees only the windows statistics flagged.</li>
            </ul>
          </div>
        </section>

        <footer className="foot">
          <div className="inner">
            <span className="brand"><Mark size={18} />{PRODUCT_NAME}</span>
            <span>Open source under Apache-2.0.</span>
            <Link href="/docs">Documentation</Link>
            <a href={REPO_URL} rel="noreferrer">Source on GitHub</a>
            <Link href="/anomalies" className="right">Open the dashboard</Link>
          </div>
        </footer>
      </div>
    </>
  );
}
