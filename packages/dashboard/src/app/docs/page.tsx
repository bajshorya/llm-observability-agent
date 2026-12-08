import Link from "next/link";
import { Callout, Code, DocPage, docMetadata } from "./doc-page";

export const metadata = docMetadata("quickstart");

export default function Quickstart() {
  return (
    <DocPage slug="quickstart">
      <p>
        This gets the whole system running on your machine and shows you a first log on the dashboard. It
        needs no AI key and no account. Everything runs locally, and nothing is sent anywhere.
      </p>

      <h2 id="requirements">What you need</h2>
      <ul>
        <li>Docker, <strong>or</strong> Node 24 and pnpm 9.</li>
        <li>About ten minutes, most of it the first Docker build.</li>
      </ul>

      <h2 id="start">1. Start it</h2>
      <Code title="terminal">{`git clone https://github.com/bajshorya/llm-observability-agent
cd llm-observability-agent
cp .env.example .env
docker compose up`}</Code>
      <p>
        That starts three containers from one image: the <strong>backend</strong> that receives logs
        (<code>localhost:4000</code>), the <strong>watch loop</strong> that looks for problems every 30
        seconds, and the <strong>dashboard</strong> (<code>localhost:3000</code>). Open the dashboard. Until
        a log arrives, the home page says it is waiting for your first one.
      </p>
      <p>
        Want a guided setup instead of editing <code>.env</code> by hand? Run <code>pnpm onboard</code>: it asks
        which AI to use, where alerts go and which repository to match, then writes the file without touching
        the lines you already have. Keys are typed hidden and never printed back.
      </p>
      <p>Without Docker, run the same three in separate terminals:</p>
      <Code title="terminal">{`pnpm install
pnpm backend      # receives logs, localhost:4000
pnpm watch        # detection and alerts, every 30 seconds
pnpm dashboard    # localhost:3000`}</Code>

      <p>
        At any point, <code>pnpm checkup</code> reads your install and says what is working and what to fix:
        whether the backend answers, whether logs are arriving, which AI and alert channels are set, and
        whether you have left it exposed. It changes nothing and exits non-zero if something would stop it
        working.
      </p>

      <h2 id="first-log">2. Send a log</h2>
      <Code title="terminal">{String.raw`NOW=$(date -u +%Y-%m-%dT%H:%M:%SZ)
curl -X POST localhost:4000/ingest \
  -H 'content-type: application/json' \
  -d '{"entries":[{
    "timestamp":"'"$NOW"'",
    "service":"my-app",
    "level":"error",
    "message":"payment failed for order 42"}]}'`}</Code>
      <p>The reply should be:</p>
      <Code>{`{"accepted":1,"rejected":0,"errors":[]}`}</Code>
      <p>
        Reload the dashboard. The strip under the headline now shows one service, and{" "}
        <Link href="/services">Services</Link> lists <code>my-app</code>. The field rules are on{" "}
        <Link href="/docs/sending-logs">the log API page</Link>; to send from a real app, see{" "}
        <Link href="/docs/integrations">Integrations</Link>.
      </p>

      <h2 id="demo">3. Watch it catch a problem, with fake traffic</h2>
      <p>
        The quickest way: <code>pnpm demo</code> (with Docker: <code>docker compose --profile demo up</code>)
        loads two hours of traffic and one incident into a running instance. It refuses to run if the backend already has logs, so it cannot pollute a real install.
        The same thing by hand:
      </p>
      <p>
        A single log will not trip anything: detection compares recent minutes with the hour before them. To
        see it work end to end, generate realistic traffic with a built-in incident. From a checkout:
      </p>
      <Code title="terminal">{`pnpm generate backfill --minutes 120                       # two hours of normal traffic
pnpm generate inject --scenario new-error --minutes 5      # then a bug appears`}</Code>
      <p>
        Within 30 seconds the <Link href="/anomalies">Anomalies</Link> page shows an incident. Open it to see
        every stage: what the statistics found, what the AI was shown, and which commit it blamed. With no
        AI configured those last stages come from a built-in stub that says so plainly, so you are looking at
        the plain-statistics baseline.
      </p>
      <p>
        For the whole pipeline in one offline command, with a scratch database that touches nothing of yours,
        run <code>bash scripts/demo.sh</code>.
      </p>

      <h3 id="baseline">Why a new service is not flagged straight away</h3>
      <p>
        Each five-minute window is judged against the previous hour, and a service needs at least 30 minutes of
        history before it is judged at all. A brand-new service therefore needs about half an hour of normal
        traffic first. Backfilling, as above, skips the wait.
      </p>

      <h2 id="ai">4. Turn on the AI (optional)</h2>
      <p>
        Without a key you still get detection, alerts and the dashboard. To have a model judge the flagged
        windows, add a key and a daily limit. See <Link href="/docs/ai-providers">AI providers and budget</Link>.
      </p>
      <Code title=".env">{`LLM_PROVIDER=gemini
GEMINI_API_KEY=your-key
WATCH_ARGS="--llm --budget 15"`}</Code>
      <Callout kind="warn">
        <p>
          With a model on, the log lines from flagged windows are sent to the provider you chose. Pick{" "}
          <code>ollama</code> if they must stay on your machine.
        </p>
      </Callout>

      <h2 id="before-exposing">Before you expose it to anyone else</h2>
      <p>
        Everything listens on <code>127.0.0.1</code> by default. Before it is reachable from another machine,
        set <code>INGEST_API_KEY</code> and <code>DASHBOARD_PASSWORD</code> in <code>.env</code> and put HTTPS in
        front. The <Link href="/docs/security">security page</Link> explains why each matters.
      </p>
    </DocPage>
  );
}
