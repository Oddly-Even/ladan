#!/bin/sh
# Ladan container entrypoint — dispatches the runtime roles.
#
#   app              Next.js server (UI + REST + MCP) on $PORT (default 3001)
#   worker-crawl     BullMQ worker for the `crawl` queue
#   worker-files     BullMQ worker for the `file-ingest` queue
#   worker-reconcile BullMQ worker for derived search-index reconciliation
#   worker-migrate   BullMQ worker for embedding-model migrations (retire A → B)
#   worker-eval      BullMQ worker for the `eval` queue (evaluation runs)
#   worker-exec      BullMQ worker for the `exec` queue (isolated query_table SQL)
#   worker-all       All queue workers (crawl + file-ingest + reconcile +
#                    embedding-migration + eval) in ONE process — small-footprint
#                    deploy. WORKER_QUEUES selects a subset (default: all), so
#                    several worker-all containers can split queues for
#                    independent horizontal scaling without the per-queue stack.
#   migrate          Run pending drizzle migrations; exits 0 on success, 1 on failure
#   cli ...          Invoke src/cli/bootstrap.ts with the remaining args
#   <anything>       Exec the args as-is (useful for `docker run … sh`)
#
# `exec` is used everywhere so PID 1 is the actual process and signals
# (SIGTERM from compose / k8s) propagate to graceful shutdown handlers.
set -eu

if [ "$#" -eq 0 ]; then
  set -- app
fi

case "$1" in
  app)
    exec bun run start
    ;;
  worker-crawl)
    exec bun src/workers/crawl.ts
    ;;
  worker-files)
    exec bun src/workers/file-ingest.ts
    ;;
  worker-reconcile)
    exec bun src/workers/reconcile.ts
    ;;
  worker-migrate)
    exec bun src/workers/migrate.ts
    ;;
  worker-eval)
    exec bun src/workers/eval.ts
    ;;
  worker-exec)
    exec bun src/workers/exec.ts
    ;;
  worker-all)
    exec bun src/workers/all.ts
    ;;
  migrate)
    exec bun src/lib/db/migrate.ts
    ;;
  cli)
    shift
    exec bun src/cli/bootstrap.ts "$@"
    ;;
  *)
    exec "$@"
    ;;
esac
