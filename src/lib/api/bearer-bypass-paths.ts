/**
 * Edge-gate allowlist for `/api/*` endpoints that authenticate with a Bearer
 * token IN THE HANDLER (provisioning or push api_key), not the operator session
 * cookie. `proxy.ts` consults this ONLY when an `Authorization: Bearer …` header
 * is present, so cookie-mode operator UI calls to the same paths (e.g. dual-mode
 * `POST /api/collections` from the browser) stay session-gated. The handler is
 * always the real authority; this just lets the bearer request reach it instead
 * of being 401'd at the edge.
 *
 * Keep this list in lockstep with the bearer-authenticated routes. Adding a new
 * bearer `/api/*` endpoint without listing it here makes it 401 before the
 * handler ever runs.
 *
 * Source: src/app/api/collections/route.ts, src/app/api/collections/[slug]/mcp/route.ts,
 * src/app/api/sources/[id]/documents/**, src/app/api/sources/[id]/sync/**,
 * src/app/api/otlp/v1/**.
 */

/** Provisioning bearer: dual-mode collection create + paired-server lookup. */
const PROVISIONING_BEARER_PATH_RE = /^\/api\/collections(?:\/[^/]+\/mcp)?$/;

/**
 * Push bearer: every per-source ingest + sync endpoint under a source id —
 * `/documents`, `/documents/bulk`, `/documents/file`, `/documents/status`,
 * `/documents/{externalId}`, and `/sync/complete`.
 */
const SOURCE_BEARER_PATH_RE = /^\/api\/sources\/[^/]+\/(?:documents|sync)(?:\/.*)?$/;

/** OTLP ingest bearer (`OTEL_INGEST_KEY`): the built-in telemetry store. */
const OTLP_BEARER_PATH_RE = /^\/api\/otlp\/v1\/(?:traces|logs|metrics)$/;

export function isBearerBypassPath(pathname: string): boolean {
  return (
    PROVISIONING_BEARER_PATH_RE.test(pathname) ||
    SOURCE_BEARER_PATH_RE.test(pathname) ||
    OTLP_BEARER_PATH_RE.test(pathname)
  );
}
