import Link from "next/link";
import { Callout, Code, DocPage, docMetadata } from "../doc-page";

export const metadata = docMetadata("commits");

export default function Commits() {
  return (
    <DocPage slug="commits">
      <p>
        For a real incident, the agent looks at what shipped shortly before it. It either names a commit, with
        its reasoning, or says plainly that none fits. This page covers where it reads commits from and how it
        decides.
      </p>

      <h2 id="source">Where commits come from</h2>
      <p>Choose one. Both give the same information to the model.</p>

      <h3 id="local">A local checkout</h3>
      <p>
        Point <code>TARGET_REPO_PATH</code> at a git checkout of the service you monitor, and keep it current
        (<code>git pull</code> on a timer). The default is a built-in demo repository, which is why a fresh
        install can demonstrate attribution with no setup.
      </p>
      <Code title=".env">{`TARGET_REPO_PATH=/srv/checkouts/orders-api`}</Code>

      <h3 id="github">GitHub, with no checkout</h3>
      <p>Read the history through the GitHub API instead:</p>
      <Code title=".env">{`GITHUB_REPO=your-org/orders-api
GITHUB_TOKEN=github_pat_...          # a fine-grained, read-only "Contents" token`}</Code>
      <ul>
        <li>A public repository works without a token, but GitHub then allows only 60 requests an hour.</li>
        <li>
          One correlation costs up to 26 requests, so use a token: it raises the limit to 5,000 an hour, and it
          is required for a private repository.
        </li>
        <li>
          <code>GITHUB_API_URL</code> is for GitHub Enterprise. An explicit <code>--repo</code> flag on the command
          line still means a local checkout.
        </li>
      </ul>
      <Callout>
        <p>
          <strong>Docker:</strong> the compose file does not mount a repository, so for a containerised setup use{" "}
          <code>GITHUB_REPO</code>. It reaches the containers through your <code>.env</code>.
        </p>
      </Callout>

      <h2 id="matching">How a commit is chosen</h2>
      <ol>
        <li>
          Candidates are the commits from the last <strong>48 hours</strong>, up to <strong>25</strong>, whichever
          binds first. Each is described by its message and the files it changed.
        </li>
        <li>
          The model must answer with a sha <strong>from that list</strong>, or <code>null</code>. A sha that is not
          a candidate is rejected, so it cannot invent one. Naming nothing is a normal, scored answer.
        </li>
        <li>
          Its reasoning and a confidence are stored and shown on the incident page.
        </li>
      </ol>
      <p>
        The failure it is designed against is blaming the most recent deploy by default. On the test cases,
        always blaming the newest commit gets none of the attributable cases right and none of the
        should-decline cases, which is why that is the baseline to beat.
      </p>
      <Callout>
        <p>
          Diff hunks can be included in this stage&apos;s packet with <code>CORRELATION_DIFFS=1</code>. It is off by
          default because it was measured to help some models decline correctly and to hurt others, which fall
          back to naming the newest commit. Turn it on only if you test your own model.
        </p>
      </Callout>

      <h2 id="diagnosis">Diagnosis reads the diff</h2>
      <p>
        If a commit is named, a second stage reads that commit&apos;s <strong>actual diff</strong> and the incident
        evidence, then answers: does this diff explain the symptoms, what is the root cause, and what change would
        fix it. The diff is mandatory here on purpose. A model that is only told which commit to defend will
        defend it; one that reads the change can disagree, and the dashboard says so when it does.
      </p>
      <p>
        <strong>The suggested fix is never applied.</strong> It is text on the incident page and, for a coding
        agent, a field it can read (see <Link href="/docs/coding-agents">Coding agents</Link>). Alerts never carry
        it.
      </p>

      <h2 id="deploys">Deploy markers</h2>
      <p>
        You can record which commit went live with <code>POST /deploys</code> (see{" "}
        <Link href="/docs/integrations#deploys">Integrations</Link>). They are stored and kept, but{" "}
        <strong>no prompt reads them yet</strong>: the matching packet is fixed inside the test cases, and adding
        deploy times would change all of them. Today the commit&apos;s own timestamp is what places it before the
        incident.
      </p>

      <h2 id="try">Trying it</h2>
      <Code title="terminal">{`pnpm correlate --preview     # the exact packet, calls no model
pnpm correlate               # match commits for real incidents that have none yet
pnpm diagnose                # read the diff of each matched commit`}</Code>
    </DocPage>
  );
}
