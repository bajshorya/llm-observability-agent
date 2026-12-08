#!/usr/bin/env bash
#
# Put sample traffic and one incident into a RUNNING instance, so the dashboard
# has something to show on first launch.
#
#   pnpm demo                          # against the backend on localhost:4000
#   INGEST_URL=http://host:4000/ingest bash scripts/seed-demo.sh
#   docker compose --profile demo up   # the same, as a one-shot container
#
# WHAT IT DOES
# Two hours of healthy traffic for orders-api, then five minutes of a new
# error (the null-price bug the project's tests use), then one detection and one
# classification pass. Classification uses whatever LLM_PROVIDER says; with the
# default stub nothing leaves the machine and nothing costs anything.
#
# IT REFUSES TO RUN AGAINST A BACKEND THAT ALREADY HAS LOGS
# Sample data mixed into a real instance is worse than an empty page: it fires
# real alerts and it is hard to tell apart afterwards. Set SEED_FORCE=1 only if
# the instance is a throwaway.
#
# It does not match a commit, because that needs a repository whose history
# overlaps "now"; see scripts/demo.sh for the full pipeline on pinned data.
set -u

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO" || exit 1

URL="${INGEST_URL:-http://localhost:4000/ingest}"
BASE="${URL%/ingest}"

say() { printf '%s\n' "$1"; }

# Wait for the backend; compose starts this the moment it reports healthy, but a
# person running it by hand may have just typed `pnpm backend` in another tab.
health=""
for _ in $(seq 1 15); do
  # node, not curl: the container image is node:slim and has no curl.
  health="$(node -e 'fetch(process.argv[1],{signal:AbortSignal.timeout(3000)}).then(r=>r.ok?r.text():process.exit(1)).then(t=>console.log(t),()=>process.exit(1))' "$BASE/health" 2>/dev/null)" && break
  health=""
  sleep 1
done
if [ -z "$health" ]; then
  say "No backend is answering at $BASE."
  say "Start it first (pnpm backend, or docker compose up), then run this again."
  exit 1
fi

if ! printf '%s' "$health" | grep -q '"lastIngestedLogAt":null' && [ "${SEED_FORCE:-}" != "1" ]; then
  say "This backend already has logs, so I will not add sample data to it."
  say "(If it is a throwaway, run again with SEED_FORCE=1.)"
  exit 0
fi

say "Loading two hours of healthy traffic for orders-api..."
pnpm --silent generate backfill --minutes 120 --url "$URL" >/dev/null || { say "Could not send logs. If INGEST_API_KEY is set, it must be in .env."; exit 1; }

say "Injecting a new error (the null-price bug)..."
pnpm --silent generate inject --scenario new-error --minutes 5 --url "$URL" >/dev/null || exit 1

say "Running detection and classification once..."
pnpm --silent detect >/dev/null 2>&1
pnpm --silent classify >/dev/null 2>&1

say ""
say "Done. Open the dashboard: ${DASHBOARD_URL:-http://localhost:3000}/anomalies"
say "The watch loop keeps detecting from here. Run pnpm checkup to see the state."
