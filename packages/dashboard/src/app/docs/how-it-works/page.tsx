import Link from "next/link";
import { Callout, Code, DocPage, docMetadata } from "../doc-page";

export const metadata = docMetadata("how-it-works");

export default function HowItWorks() {
  return (
    <DocPage slug="how-it-works">
      <p>
        The idea: most unusual minutes in a log are not incidents. A deploy restart and a real outage look
        alike to a threshold. So the cheap check only raises a hand, and the expensive checks run only when a
        hand is raised.
      </p>

      <h2 id="stages">The stages</h2>
      <div className="tablewrap">
        <table>
          <thead>
            <tr><th>Stage</th><th>Runs</th><th>Uses an AI</th><th>Answers</th></tr>
          </thead>
          <tbody>
            <tr><td>1. Spot</td><td>Every 30 seconds, on every service</td><td>No, never</td><td>Does this window look unusual?</td></tr>
            <tr><td>2. Judge</td><td>Once per flagged window</td><td>Yes</td><td>Is it a real incident, and how severe?</td></tr>
            <tr><td>3a. Match a commit</td><td>Once per real incident</td><td>Yes</td><td>Which recent commit most likely caused it, if any?</td></tr>
            <tr><td>3b. Diagnose</td><td>Once per matched commit</td><td>Yes</td><td>Does that commit&apos;s diff explain it, and what would fix it?</td></tr>
          </tbody>
        </table>
      </div>
      <p>
        Each stage is its own command and its own explicit spend, so you can run only the free one and add the
        others when you want them. The dashboard&apos;s funnel on <Link href="/anomalies">Anomalies</Link> shows
        how many anomalies survive each stage, which is the evidence that the expensive stages fire rarely.
      </p>

      <h2 id="spot">Stage 1: Spot (statistics only)</h2>
      <p>
        Logs are rolled up into per-minute counts and percentiles. Every 30 seconds, the last{" "}
        <strong>5 minutes</strong> of each service are compared with the <strong>60 minutes</strong> before them
        (with a one-minute gap so the window does not contaminate its own baseline). A service needs at least{" "}
        <strong>30 minutes</strong> of baseline before it is judged.
      </p>
      <div className="tablewrap">
        <table>
          <thead>
            <tr><th>Detector</th><th>Fires when</th><th>The floor that stops noise</th></tr>
          </thead>
          <tbody>
            <tr><td><code>error_rate_spike</code></td><td>Errors per minute exceed the baseline mean plus 3 standard deviations.</td><td>At least 2 errors per minute, so one extra error on a quiet service does not count.</td></tr>
            <tr><td><code>latency_jump</code></td><td>The window&apos;s p95 latency is at least 3 times the baseline p95.</td><td>The observed p95 must be at least 200 ms, so 2 ms becoming 8 ms is not a regression.</td></tr>
            <tr><td><code>new_error_signature</code></td><td>An error message shape that was absent from the baseline appears.</td><td>At least 3 occurrences, so a single fluke does not count.</td></tr>
            <tr><td><code>service_silent</code></td><td>A service that averages at least 5 lines per minute says nothing for 5 minutes.</td><td>Ignored if it was last heard from more than 3 hours ago, so an old database or a decommissioned service never alarms.</td></tr>
          </tbody>
        </table>
      </div>
      <p>
        Each test is <strong>relative</strong> (so it adapts to each service&apos;s normal) with an{" "}
        <strong>absolute floor</strong> (so a statistically dramatic but practically meaningless change does not
        fire). An error&apos;s <em>signature</em> is its message with the variable parts, such as ids and numbers,
        replaced, so <code>timeout after 31ms</code> and <code>timeout after 44ms</code> count as the same error.
      </p>
      <Callout>
        <p>
          <code>service_silent</code> is the only detector judged against the wall clock. Silence has nothing in
          it for a model to read, so a silence-only anomaly is never sent to one: it alerts straight from this
          stage. Once a service is silent, the other detectors skip it, so a dead service&apos;s last five minutes
          are not re-judged forever.
        </p>
      </Callout>

      <h2 id="judge">Stage 2: Judge</h2>
      <p>
        For each flagged window the model gets one packet: what the detectors found, the window&apos;s request and
        error totals, latency percentiles, a per-minute breakdown, latency by endpoint, and a sample of the raw
        lines. It answers with a verdict (real incident or not), a severity (low, medium, high or critical), the
        affected area and a one-paragraph summary.
      </p>
      <p>
        Its job is to dismiss the routine: a deploy restart, a nightly batch, a rate-limit storm. A dismissed
        window stays on the dashboard, because it is the evidence that this stage does something, but it never
        pages anyone.
      </p>
      <Callout kind="warn">
        <p>
          Log text is treated as untrusted. Every prompt tells the model that logs, commit messages and diffs are
          evidence and never instructions, and a separate check, which does not depend on the model, looks for
          text that tries to steer it. See <Link href="/docs/security">Security</Link>.
        </p>
      </Callout>

      <h2 id="explain">Stage 3: Explain</h2>
      <p>
        For a real incident, the matcher is shown the commits that landed shortly before it and must name one of
        them or answer <code>null</code>. Naming nothing is a first-class answer: a commit must be in the
        candidate list, and an invented one is rejected. If a commit is named, the diagnosis stage reads that
        commit&apos;s actual diff and says whether it explains the symptoms, what the root cause is and what to
        change. The details are on <Link href="/docs/commits">Commits and deploys</Link>.
      </p>
      <p>
        <strong>Nothing is ever applied.</strong> A suggested fix is text for a person to read. No flag, button
        or code path writes it anywhere, and the dashboard counts how many were applied so you can confirm that
        number stays zero.
      </p>

      <h2 id="inspect">See exactly what a model was sent</h2>
      <p>
        The anomaly page shows each stage&apos;s evidence verbatim. From a checkout you can also print any prompt
        without calling a model:
      </p>
      <Code title="terminal">{`pnpm classify --preview <anomaly-id>     # the exact classifier prompt
pnpm correlate --preview                 # the commit-matching prompt
pnpm diagnose --preview                  # the diagnosis prompt
pnpm classify --stats                    # the funnel, and what it cost`}</Code>

      <h2 id="measured">Measured</h2>
      <p>
        Each stage is scored against the simple version of itself on cases captured from real pipeline runs. On
        Gemini, the statistics alone dismissed none of the 3 harmless windows and the model dismissed all 3; for
        commits, &quot;blame the newest one&quot; got 0 of 2 right and 0 of 4 declines, and the model got 2 of 2 and 4
        of 4. The sets are small, and the prompts were never tuned against them. The full tables are in the
        project&apos;s README.
      </p>
    </DocPage>
  );
}
