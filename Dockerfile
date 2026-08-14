# syntax=docker/dockerfile:1.7
#
# Ladan — multi-role production image.
#
# One image, four roles (selected by CMD):
#   app           — Next.js server (UI + REST + MCP) on port 3001
#   worker-crawl  — BullMQ worker for the `crawl` queue
#   worker-files  — BullMQ worker for the `file-ingest` queue
#   migrate       — apply pending drizzle migrations and exit (init container)
#   cli ...       — invoke `src/cli/bootstrap.ts` with the remaining args
#
# Build:   docker build -t ladan:dev .
# Run:     docker run --rm --env-file .env -p 3001:3001 ladan:dev
# Migrate: docker run --rm --env-file .env ladan:dev migrate
#
# Why no `output: 'standalone'`: next.config.mjs declares 30+ serverExternalPackages
# (Crawlee, OTel SDK, native bindings). Standalone's file tracing has been brittle
# against that combination, so we carry full production node_modules instead. The
# tradeoff is image size (~700MB) for predictability.

ARG BUN_VERSION=1
# The release version, passed by the release workflow. `package.json` stays at
# 0.0.0 (releases are GHCR semver tags, not npm publishes), so this is the only
# place the running build learns its own version. Unset ⇒ a development build,
# where bundle compatibility ranges are treated as satisfied.
ARG LADAN_VERSION=

# ─── Stage 1: full dependencies (incl. dev) for the build ─────────────────────
FROM oven/bun:${BUN_VERSION}-slim AS deps
WORKDIR /app
COPY package.json bun.lock ./
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile

# ─── Stage 2: build .next/ ────────────────────────────────────────────────────
# Next.js 16 Turbopack requires worker_threads features Bun hasn't implemented.
FROM node:22-slim AS build
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
# --link materializes the ~1GB node_modules copy as an independent layer
# instead of merging it into the stage's snapshot — significantly faster.
COPY --link --from=deps /app/node_modules ./node_modules
COPY . .
# The trailing rm keeps any residual .next/cache out of the .next copied
# into the runner stage.
RUN DATABASE_URL="postgres://build:build@localhost:5432/build" \
    REDIS_URL="redis://localhost:6379" \
    APP_ENCRYPTION_KEY="AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" \
    S3_ENDPOINT="http://localhost:9000" \
    S3_REGION="us-east-1" \
    S3_BUCKET="build" \
    S3_ACCESS_KEY_ID="build" \
    S3_SECRET_ACCESS_KEY="build" \
    node_modules/.bin/next build \
    && rm -rf .next/cache

# ─── Stage 3: production-only node_modules (slimmer than the build's) ────────
FROM oven/bun:${BUN_VERSION}-slim AS prod-deps
WORKDIR /app
COPY package.json bun.lock ./
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile --production

# ─── Stage 4: runner ─────────────────────────────────────────────────────────
FROM oven/bun:${BUN_VERSION}-slim AS runner
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends procps && rm -rf /var/lib/apt/lists/*
# Kamal discovers its containers by the `service` label and bakes it into images
# it builds itself; an externally-built image must carry it for `kamal deploy`.
LABEL service="ladan"
ARG LADAN_VERSION=
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV HOSTNAME=0.0.0.0
ENV PORT=3001
ENV LADAN_VERSION=${LADAN_VERSION}

# `oven/bun:*-slim` already ships a non-root `bun` user (uid 1000). Reuse it
# rather than creating another account; the COPY --chown lines wire ownership
# without an explicit chown layer. --link builds each COPY as an independent
# layer (no sequential snapshot merging — much faster for the big node_modules
# copy) but can't resolve names from /etc/passwd, hence numeric 1000:1000.
COPY --link --chown=1000:1000 --from=prod-deps /app/node_modules ./node_modules
COPY --link --chown=1000:1000 --from=build /app/.next ./.next
COPY --link --chown=1000:1000 --from=build /app/package.json /app/bun.lock ./
COPY --link --chown=1000:1000 --from=build /app/next.config.mjs ./next.config.mjs
COPY --link --chown=1000:1000 --from=build /app/tsconfig.json ./tsconfig.json
COPY --link --chown=1000:1000 --from=build /app/postcss.config.mjs ./postcss.config.mjs
COPY --link --chown=1000:1000 --from=build /app/drizzle ./drizzle
COPY --link --chown=1000:1000 --from=build /app/src ./src
COPY --link --chown=1000:1000 --from=build /app/data ./data
COPY --link --chown=1000:1000 --from=build /app/LICENSE ./LICENSE
COPY --link --chmod=0755 docker/entrypoint.sh /usr/local/bin/ladan-entrypoint

USER bun
EXPOSE 3001

# Liveness probe — uses Bun's built-in fetch so the image doesn't need curl.
# Worker roles override `healthcheck: disable: true` in compose since they
# don't bind HTTP.
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=5 \
  CMD bun -e "fetch('http://127.0.0.1:'+(process.env.PORT||3001)+'/api/healthz').then(r=>{process.exit(r.ok?0:1)}).catch(()=>process.exit(1))"

ENTRYPOINT ["/usr/local/bin/ladan-entrypoint"]
CMD ["app"]
