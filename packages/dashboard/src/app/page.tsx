/**
 * The product page: what this is, why believe it, and how to connect an app.
 * The dashboard proper lives under /anomalies, /services and /costs.
 *
 * Server-rendered like every page here. Three small client islands add motion
 * and nothing else: the dot-matrix field behind the hero, the hero's product
 * window (it replays one demo incident), and InView, which tells a panel when
 * it has scrolled into view. The connect tabs and the FAQ are radio inputs and
 * <details>, so they work without JavaScript. The one live part is the strip
 * under the hero, which reads this instance's own database (and says so plainly
 * when there is none yet).
 *
 * Every number on the page is either read from the database or taken from the
 * README's "Measured" tables, which come from eval runs against pinned cases.
 * Anything illustrative is labelled as an example.
 */

import Link from "next/link";
import { NoDatabaseError } from "@/lib/db";
import { formatAge } from "@/lib/format";
import { sendSnippets } from "@/lib/first-run";
import { PRODUCT_NAME, REPO_URL } from "@/lib/product";
import { getFunnel, getIngestStatus } from "@/lib/queries";
import { pageScope } from "@/lib/scope";
import { Mark } from "./shell";
import { HeroField } from "./home/hero-field";
import { HeroWindow } from "./home/hero-window";
import { InView } from "./home/in-view";
import "./home.css";

export const dynamic = "force-dynamic";

type Instance =
  | { kind: "no-database" }
  | { kind: "no-logs" }
  | { kind: "live"; services: number; anomalies: number; real: number; lastLogAt: Date };

async function readInstance(now: Date): Promise<Instance> {
  try {
    const [services, funnel] = await Promise.all([getIngestStatus(pageScope(), now), getFunnel(pageScope())]);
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

function MarketingNav() {
  return (
    <header className="mnav">
      <Link href="/" className="mnav-tab">
        <Mark size={20} />
        <span>{PRODUCT_NAME}</span>
      </Link>
      <nav className="mnav-links" aria-label="Main">
        <a href="#how">How it works</a>
        <a href="#proof">Proof</a>
        <a href="#connect">Connect</a>
        <Link href="/docs">Docs</Link>
        <a href={REPO_URL} rel="noreferrer">GitHub</a>
      </nav>
      <div className="mnav-r">
        <Link href="/anomalies" className="mnav-ghost">Dashboard</Link>
        <a href="#connect" className="mnav-cta">Get started</a>
      </div>
    </header>
  );
}

function InstanceStrip({ instance, now }: { instance: Instance; now: Date }) {
  if (instance.kind === "live") {
    return (
      <section className="instance" aria-label="This instance">
        <div className="inner">
          <p><span className="dot on" aria-hidden="true" />This instance is receiving logs</p>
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
        <a className="go" href="#connect">Connect your app</a>
      </div>
    </section>
  );
}

/** Error rate over time: a flat, noisy baseline, then a step. Drawn in when scrolled to. */
function SpotPanel() {
  const base = "0,62 14,60 28,63 42,59 56,62 70,60 84,63 98,61 112,59 126,62 140,60 154,63 168,61 182,60 196,62 210,59 224,62 238,60 252,61 266,59 280,62";
  return (
    <div className="card">
      <div className="card-h"><span className="chip alarm">New error</span><span className="mono dim">orders-api</span></div>
      <h3 className="card-t">Errors per minute jumped</h3>
      <div className="two">
        <div className="metric">
          <p className="k">Error rate</p>
          <p className="big alarm">31%</p>
          <p className="n">Normal 0.2%</p>
        </div>
        <div className="metric">
          <p className="k">Fires when</p>
          <p className="big sm">mean + 3σ</p>
          <p className="n">and at least 2 errors a minute</p>
        </div>
      </div>
      <svg className="hspark" viewBox="0 0 400 90" role="img" aria-label="Error rate stays flat, then jumps sharply in the last minutes.">
        <rect x="0" y="50" width="400" height="20" className="band" />
        <polyline points={base} className="line base" pathLength={1} />
        <polyline points="280,62 296,60 306,22 322,10 340,8 360,12 400,9" className="line hot" pathLength={1} />
        <line x1="296" y1="0" x2="296" y2="90" className="mark" />
      </svg>
      <p className="haxis"><span>last hour</span><span>now</span></p>
    </div>
  );
}

function JudgePanel() {
  return (
    <div className="card">
      <div className="card-h"><span className="chip">Judged</span><span className="mono dim">same statistics, two answers</span></div>
      <div className="verdicts">
        <div className="vcard off">
          <p className="vh"><b>Deploy restart</b><span className="chip">Dismissed</span></p>
          <p>Errors for under a minute while the service came back, then normal. Routine, so nobody is paged.</p>
        </div>
        <div className="vcard on">
          <p className="vh"><b>TypeError on POST /orders</b><span className="chip alarm">Real, high</span></p>
          <p>A new failure that starts at once and does not stop. The same error repeats on every order.</p>
        </div>
      </div>
      <p className="stage-note">Illustrative. The model reads the actual log lines, not these summaries.</p>
    </div>
  );
}

function ExplainPanel() {
  return (
    <div className="card">
      <div className="card-h"><span className="chip">Commit</span><span className="mono dim">0c701a0</span></div>
      <h3 className="card-t">feat(pricing): show the promotional total on order responses</h3>
      <p className="why">
        Most orders have no promotion, so <code>discounted_cents</code> is null, and this change formats it anyway.
      </p>
      <pre className="diff" aria-label="Suggested change to src/lib/pricing.js">
        <span className="f">src/lib/pricing.js</span>
        <span className="c"> function formatDiscountedPrice(order) {"{"}</span>
        <span className="a">{"+  if (order.discounted_cents == null) return null;"}</span>
        <span className="c">{"   return formatPrice(order.discounted_cents);"}</span>
        <span className="c"> {"}"}</span>
      </pre>
      <p className="stage-note">A suggestion for a person to review. Nothing here can change your repository.</p>
    </div>
  );
}

function AgentPanel() {
  return (
    <div className="card term">
      <p><span className="dim">&gt;</span> What broke in orders-api in the last hour?</p>
      <p className="dim">● get_anomalies</p>
      <p>New <code>TypeError</code> on POST /orders since 19:00.</p>
      <p>Judged a real incident, <span className="alarm">high</span>.</p>
      <p>Most likely commit <code>0c701a0</code>, pricing. Suggested fix: handle a null <code>discounted_cents</code> before formatting.</p>
      <p className="stage-note">An example of what your agent can ask for, over three read-only tools.</p>
    </div>
  );
}

function Feature({
  n, chip, title, lead, bullets, panel, flip,
}: {
  n?: string;
  chip: string;
  title: string;
  lead: string;
  bullets: Array<[string, string]>;
  panel: React.ReactNode;
  flip?: boolean;
}) {
  return (
    <section className="feat">
      <div className={`inner feat-grid${flip ? " flip" : ""}`}>
        <div className="copy">
          <p className="num">{n ?? "+"}</p>
          <div className="bracket">
            <span className="chip line">{chip}</span>
            <h2 className="disp">{title}</h2>
            <p className="lead">{lead}</p>
            <ul className="bul">
              {bullets.map(([b, t]) => (
                <li key={b}><b>{b}</b> {t}</li>
              ))}
            </ul>
          </div>
        </div>
        <InView className="showcase">{panel}</InView>
      </div>
    </section>
  );
}

const PROOF: Array<{ what: string; note?: string; without: string; withAi: string }> = [
  { what: "Harmless windows dismissed", note: "a deploy restart, a nightly batch, a rate-limit storm", without: "0/3", withAi: "3/3" },
  { what: "Real incidents confirmed", without: "2/3", withAi: "3/3" },
  { what: "Right commit named", note: "against blaming the newest commit", without: "0/2", withAi: "2/2" },
  { what: "Said “no commit caused this”", note: "the cases where blaming anything is wrong", without: "0/4", withAi: "4/4" },
];

export default async function Home() {
  const now = new Date();
  const instance = await readInstance(now);
  const snippets = sendSnippets({ now, hasKey: Boolean(process.env["INGEST_API_KEY"]?.trim()) });

  return (
    <div className="home">
      <MarketingNav />

      <section className="hero">
        <HeroField />
        <div className="hero-in">
          <h1 className="disp">
            <span className="ln" style={{ "--i": 0 } as React.CSSProperties}><span>Know which</span></span>
            <span className="ln" style={{ "--i": 1 } as React.CSSProperties}><span>spikes are real.</span></span>
            <span className="ln" style={{ "--i": 2 } as React.CSSProperties}><span>Find the commit.</span></span>
          </h1>
          <p className="sub">
            Plain statistics watch your logs for free. When something looks off, an AI reads only that
            window, decides whether it is a real incident or routine noise, and names the commit most
            likely responsible. You get one message, and only when it matters.
          </p>
          <div className="cta">
            <a className="btn primary" href="#connect">Get started</a>
            <Link className="btn" href="/anomalies">Open the dashboard</Link>
          </div>
          <p className="fine">Self-hosted and open source. Your logs and API keys stay on your machine.</p>
        </div>
        <div className="hero-win">
          <HeroWindow />
        </div>
      </section>

      <InstanceStrip instance={instance} now={now} />

      <section className="plug" aria-label="Works with">
        <div className="inner">
          <p>Works with</p>
          <ul>
            <li>OpenTelemetry</li>
            <li>pino</li>
            <li>winston</li>
            <li>GitHub</li>
            <li>Slack</li>
            <li>Discord</li>
            <li>MCP</li>
            <li>Gemini</li>
            <li>Ollama</li>
          </ul>
        </div>
      </section>

      <div id="how" />
      <Feature
        n="01"
        chip="Free, every 30 seconds"
        title="Spot what is unusual"
        lead="Statistics compare each service's last five minutes with the hour before it. No AI is involved, so most minutes end here and cost nothing."
        bullets={[
          ["Four detectors:", "error spikes, latency jumps, new error messages, and services that go silent."],
          ["Floors against noise:", "a dramatic but meaningless change, like 2 ms becoming 8 ms, never fires."],
          ["Never calls a model:", "this stage is free and stays free."],
        ]}
        panel={<SpotPanel />}
      />
      <Feature
        n="02"
        chip="Only flagged windows"
        title="Judge real from routine"
        lead="A deploy restart and a real outage look alike to a threshold. A model reads the actual log lines and answers one question: is this a real incident?"
        bullets={[
          ["Routine is dismissed:", "restarts, nightly batches and rate-limit storms never page you."],
          ["Your key, your limit:", "you pick the provider and a daily budget, so a bad day is not a surprise bill."],
          ["Hard to trick:", "log text is untrusted, and lines that try to instruct the model are flagged."],
        ]}
        panel={<JudgePanel />}
        flip
      />
      <Feature
        n="03"
        chip="Only real incidents"
        title="Name the commit, or say none fits"
        lead="It reads your recent commits and names the likely cause. When nothing fits, it says so plainly instead of blaming the newest one."
        bullets={[
          ["Commit matching:", "from a local checkout or the GitHub API, over the last 48 hours."],
          ["Reads the diff:", "then suggests a fix, with its reasoning shown."],
          ["A person applies it:", "nothing in the code can change your repository."],
        ]}
        panel={<ExplainPanel />}
      />
      <Feature
        chip="For your coding agent"
        title="Ask it from your editor"
        lead="Connect Claude Code, Cursor or any MCP client and ask what broke and which commit did it. The answer comes from your own instance."
        bullets={[
          ["Three read-only tools:", "list incidents, get one incident, and get costs."],
          ["One line to connect:", "claude mcp add, pointed at this repository."],
          ["Nothing leaves your machine", "except what your agent already sends to its own model."],
        ]}
        panel={<AgentPanel />}
        flip
      />

      <section className="proof" id="proof">
        <div className="inner">
          <h2 className="disp">Measured against the obvious alternative</h2>
          <p className="lead">
            Each tier is scored against the simple version of itself, on test cases captured from real
            pipeline runs.
          </p>
          <div className="proof-head" aria-hidden="true"><span /><span>Without the AI</span><span>With it</span></div>
          <ul className="proof-rows">
            {PROOF.map((row) => (
              <li key={row.what}>
                <p>
                  <b>{row.what}</b>
                  {row.note ? <small>{row.note}</small> : null}
                </p>
                <p className="sc off"><span className="sr">Without the AI: </span>{row.without}</p>
                <p className="sc on"><span className="sr">With it: </span>{row.withAi}</p>
              </li>
            ))}
          </ul>
          <p className="footnote">
            Scored with Gemini on synthetic but realistic traffic. The sets are small, so read this as
            evidence that the design works, not a promise about your logs. The cases and the scoring code
            are in the repository, and the prompts were never tuned against them.
          </p>
        </div>
      </section>

      <section className="pages">
        <div className="inner">
          <h2 className="disp">Alerts that mean something</h2>
          <p className="lead">It pages you for three things only. A raw spike never pages.</p>
          <div className="three">
            <div><h3>A real incident</h3><p>Judged real, at or above the severity you set.</p></div>
            <div><h3>A silent service</h3><p>A service that normally talks has said nothing for five minutes.</p></div>
            <div><h3>An attempted trick</h3><p>Log text that looks like it is trying to tell the AI what to conclude.</p></div>
          </div>
          <p className="footnote">Slack, Discord, email or a signed webhook. Log text is escaped for each, because logs can contain anything.</p>
        </div>
      </section>

      <section className="connect" id="connect">
        <div className="inner">
          <h2 className="disp">Connect your app in a few minutes</h2>
          <p className="lead">
            You run it yourself. Nothing is sent to us, and the AI is optional. The{" "}
            <Link href="/docs">documentation</Link> has the full guide.
          </p>
          <ol className="steps">
            <li>
              <h3>Run it</h3>
              <p>You need Docker, or Node 24 and pnpm. This starts the backend, the detection loop and the dashboard.</p>
              <pre className="hcode">{`git clone ${REPO_URL}
cd llm-observability-agent
cp .env.example .env
docker compose up`}</pre>
              <p className="hnote">The backend listens on localhost:4000 and the dashboard on localhost:3000. Before you expose either, set <code>INGEST_API_KEY</code> and <code>DASHBOARD_PASSWORD</code> in <code>.env</code> and put HTTPS in front.</p>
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
                <div className="panel p-otel"><pre className="hcode">{snippets.otlp}</pre></div>
                <div className="panel p-node"><pre className="hcode">{snippets.node}</pre></div>
                <div className="panel p-curl"><pre className="hcode">{snippets.curl}</pre></div>
              </div>
              <p className="hnote">The Node client is not on npm yet, so use it from this repository, or send with OpenTelemetry or plain HTTP. Once a log arrives, the strip under the headline fills in.</p>
            </li>
            <li>
              <h3>Turn on the AI (optional)</h3>
              <p>Without it you still get detection and the dashboard. With it, flagged windows get judged.</p>
              <pre className="hcode">{`# in .env
LLM_PROVIDER=gemini
GEMINI_API_KEY=your-key
WATCH_ARGS="--llm --budget 15"

docker compose up -d`}</pre>
            </li>
          </ol>
        </div>
      </section>

      <section className="models" id="models">
        <div className="inner">
          <h2 className="disp">Bring your own AI</h2>
          <p className="lead">
            The key is yours and stays in your <code>.env</code>. When the AI is on, the log lines from
            flagged windows go to the provider you chose. Pick Ollama and they never leave your machine.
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

      <section className="limits" id="limits">
        <div className="inner">
          <h2 className="disp">What it will not do</h2>
          <p className="lead">Written down, so you can hold it to them.</p>
          <ul className="never">
            <li><b>Apply a fix.</b> It suggests one and shows its reasoning. A person decides.</li>
            <li><b>Spend your AI quota from a button.</b> The dashboard is read-only, and so is its database connection.</li>
            <li><b>Page you on a raw spike.</b> That is the noisy system this replaces.</li>
            <li><b>Trust your logs as instructions.</b> Lines that try to steer the AI are flagged, and the flag does not depend on the model.</li>
            <li><b>Read your whole log history.</b> The AI sees only the windows statistics flagged.</li>
          </ul>
        </div>
      </section>

      <section className="faq" id="faq">
        <div className="inner">
          <h2 className="disp">Questions</h2>
          <div className="qa">
            <details>
              <summary>Do I need to write alert rules?</summary>
              <p>No. Detection compares each service with its own recent past, so there are no thresholds to set. You choose how severe an incident must be before it pages you.</p>
            </details>
            <details>
              <summary>Where do my logs go?</summary>
              <p>To your own machine. When the AI is on, the log lines from flagged windows go to the provider you chose, and nothing goes to us. With Ollama nothing leaves at all.</p>
            </details>
            <details>
              <summary>What does it cost?</summary>
              <p>The software is free and open source under Apache-2.0. You pay only your AI provider, if you use one, and a daily request budget caps it. Gemini and NVIDIA have free tiers.</p>
            </details>
            <details>
              <summary>Can it change my code?</summary>
              <p>No. It suggests a fix and a person applies it. There is no code path that writes to your repository.</p>
            </details>
            <details>
              <summary>Does it work without a git repository?</summary>
              <p>Yes. Detection and judging work on logs alone. Connecting a repository adds the commit and the suggested fix.</p>
            </details>
          </div>
        </div>
      </section>

      <section className="finale">
        <div className="inner">
          <h2 className="disp">Run it on your machine today</h2>
          <pre className="hcode">docker compose up</pre>
          <div className="cta">
            <a className="btn primary" href="#connect">Get started</a>
            <Link className="btn" href="/docs">Read the docs</Link>
          </div>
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
  );
}
