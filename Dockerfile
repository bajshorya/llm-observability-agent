# One image for every process: the compose file picks the command.
#   backend    node via tsx   POST /ingest, POST /v1/logs, GET /health
#   watch      node via tsx   detect + alert loop (add --llm flags to spend quota)
#   dashboard  next start     read-only UI
#
# Kept simple on purpose: the repo has no build step between packages (it runs
# TypeScript through tsx), so the image carries dev dependencies too. That costs
# size, not correctness; slim it when image size starts to matter.
# trixie, not bookworm: better-sqlite3's prebuilt binary needs glibc 2.38 and
# bookworm has 2.36, so it failed to load, then fell back to a compile that
# needs a toolchain. Newer glibc lets the bundled binary load, and install
# scripts are skipped because better-sqlite3's own install step is an
# unconditional `node-gyp rebuild` that would need python and g++ for nothing.
FROM node:24-trixie-slim

# Same pnpm as package.json's packageManager. Global, so the non-root user can
# run it without Corepack trying to download anything at start-up.
RUN npm install -g pnpm@9.15.4

WORKDIR /app
COPY . .
# `next build` imports the db module, which creates an empty ./data/dev.db;
# it is removed so the image carries no database.
RUN pnpm install --frozen-lockfile --ignore-scripts \
 && pnpm dashboard:build \
 && rm -rf /app/data \
 && mkdir /data \
 && chown node:node /data

ENV NODE_ENV=production \
    DATABASE_URL=file:/data/obs.db
VOLUME /data
USER node
EXPOSE 4000 3000
CMD ["pnpm", "--filter", "@obs/backend", "start"]
