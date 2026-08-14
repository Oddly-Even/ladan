/**
 * Surface-agnostic streamable-HTTP shell for every MCP wire endpoint.
 *
 * `/mcp/{slug}` (a configured `mcp_server` row) and `/mcp/runtime/{channelRef}`
 * (a service channel's derived surface) differ only in how a URL segment
 * resolves to a caller ceiling and a tool source. Everything else — the session
 * map, the idle sweep, session-id folding, the elicitation gate, the shared
 * body parse, tracing, audit, and the `WWW-Authenticate` mapping — is identical,
 * and lives here. A route handler is a thin adapter: it supplies a `resolve`
 * function and exports the returned handler as GET/POST/DELETE.
 *
 * Session model: protocol-native fast path + stateless reconstitute fallback.
 *   - On `initialize` (no `Mcp-Session-Id` header), the transport mints a
 *     fresh session id via `sessionIdGenerator`, stores the McpServer +
 *     transport pair in the module-level `SESSIONS` map, and returns the
 *     id in the response header.
 *   - On subsequent requests carrying that same id, we hit the cached
 *     entry and reuse the live transport. Tools read `extra.sessionId`
 *     per-call (file-workbench uses this for cross-session file isolation).
 *   - **Reconstitute path** (this matters when the client persists the
 *     session id past our process lifetime — a chat host can bind the id
 *     to its chat-session row, so it survives a knowledge-server restart, or
 *     the 1-hour idle eviction sweep). When a request arrives with an
 *     `Mcp-Session-Id` we don't recognize, we spin a fresh transport in
 *     stateless mode (`sessionIdGenerator: undefined`), pre-bind
 *     `transport.sessionId = <header>` so `extra.sessionId` propagates,
 *     handle the one request, and discard. No initialize is required —
 *     stateless transports skip that enforcement. Per the SDK contract,
 *     a stateless transport cannot be reused, so we don't cache it.
 *   - The URL's `?tools=` param (exposure: flat/discovery/code) is parsed on
 *     every request and baked into the built instance; it is part of the
 *     session-map key, so a client must keep using the same URL it
 *     initialized with (it does — the URL is its configured endpoint).
 *   - DELETE removes a hot session from the map.
 *   - The idle-TTL sweep evicts dead sessions so the map can't grow
 *     unbounded; the reconstitute path catches any subsequent requests
 *     for evicted ids.
 *
 * Cross-origin concerns:
 *   - CORS preflight via the shared helpers in `src/lib/mcp/cors.ts`.
 *   - Bearer auth runs in the surface resolver (not in proxy.ts) so the proxy
 *     import graph stays light. We re-check bearer-vs-surface matching on every
 *     request so an attacker can't hijack a session id from surface A and
 *     replay it against surface B.
 *
 * Audit:
 *   - Every `tools/call` JSON-RPC request lands in `audit_log` as
 *     `mcp.tool.call`. Arguments are redacted before storage.
 *   - The reconstitute branch additionally writes a
 *     `mcp.session.reconstitute` row so incident timelines show that a
 *     supposedly-extinct session id was rehydrated.
 *   - The target type and the surface-identifying params come from the
 *     resolution (`mcp_server` for configured endpoints, `service_channel`
 *     for runtime channels).
 */
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ResolveMcpServerFailure } from "@/lib/mcp/mcp-servers";
import {
  exposureCacheKey,
  parseToolsParam,
  type ExposureMode,
  type ExposureSettings,
} from "@/lib/mcp/exposure";
import { createMcpServerInstance, type CreateMcpServerOptions } from "@/lib/mcp/server";
import { mcpJsonError, mcpOptionsResponse, withMcpCors } from "@/lib/mcp/cors";
import { loadConfig } from "@/lib/config";
import { logger } from "@/lib/logger";
import { tracer } from "@/lib/otel";
import { recordAudit } from "@/lib/audit/recorder";
import { callerAuditParams } from "@/lib/audit/caller-params";
import { auditSourceIp } from "@/lib/audit/source-ip";
import { httpStatusForCode } from "@/lib/auth/oauth/types";
import type { CallerIdentity } from "@/lib/auth/oauth/types";
import type { ApiKeyCeiling } from "@/lib/auth/api-keys";
import type { ActorKind } from "@/lib/audit/types";
import type { ToolContext } from "@/lib/mcp/templates/types";
import type { ToolCallerActor } from "@/lib/auth/authz-context";
import type { Capability } from "@/lib/mcp/tools/capabilities";

/** Audit identity of the surface a request resolved to. */
export type McpSurfaceAudit = {
  /** `audit_log.target_type` — `"mcp_server"` or `"service_channel"`. */
  targetType: string;
  /**
   * Surface-identifying params merged into both the `mcp.tool.call` and
   * `mcp.session.reconstitute` rows (`{ slug }` for configured endpoints,
   * `{ channelRef, serviceSlug }` for runtime channels).
   */
  extraParams: Record<string, unknown>;
};

/** A resolved, authorized MCP surface — everything the shell needs to serve it. */
export type McpSurfaceSuccess = {
  ok: true;
  /** `mcp_server.id` OR `service_channel.id`. Owns sessions, audit target, storage keys. */
  surfaceId: string;
  /** Human-facing handle for tracing, logs, and `ToolContext.mcpServerSlug`. */
  slug: string;
  authMode: "api_key" | "oauth" | "enterprise_oauth" | "none";
  apiKeyId: string | null;
  identity: CallerIdentity | null;
  keyCeiling: ApiKeyCeiling | null;
  /**
   * Tool source. Omit for configured endpoints (the `mcp_server` row's template
   * materialization); runtime channels pass the shared runtime resolver.
   */
  resolveTools?: CreateMcpServerOptions["resolveTools"];
  /**
   * Exposure resolution for this surface, given the URL's parsed `?tools=`
   * modes. Omit ⇒ `createMcpServerInstance` reads the `mcp_server` row's
   * template config. A derived surface has no template row, so it supplies
   * this and the DB read is skipped.
   */
  exposureFor?: (requested: ExposureMode[] | null) => ExposureSettings;
  audit: McpSurfaceAudit;
};

/**
 * A rejected request. Reuses the configured-endpoint failure shape so the
 * `WWW-Authenticate` mapping is shared; `resourceMetadataUrl` lets a surface
 * whose PRM does not live at `/.well-known/oauth-protected-resource/mcp/{slug}`
 * name its own document.
 */
export type McpSurfaceFailure = ResolveMcpServerFailure & {
  resourceMetadataUrl?: string | null;
};

export type McpSurfaceResolution = McpSurfaceSuccess | McpSurfaceFailure;

type SessionEntry = {
  surfaceId: string;
  server: McpServer;
  transport: WebStandardStreamableHTTPServerTransport;
  lastActive: number;
};

/**
 * Process-local session map, shared by every MCP surface. Single-tenant
 * deployments run one Next.js instance, so a Map is fine; if we ever scale
 * horizontally this would need Redis or sticky routing.
 *
 * Keyed by `apiKeyId ‖ exposure ‖ sessionId`, NOT the bare session id: two
 * assistant-keys with different collection/capability scopes could legitimately
 * present the same `Mcp-Session-Id` (a chat host may bind one session id to a
 * conversation regardless of which key authorizes it). Sharing the cached,
 * scope-baked McpServer instance between them would leak one key's broader
 * surface to the other. The composite key makes a different bearer a cache
 * miss → fresh scoped build. The exposure component does the same for the
 * URL's `?tools=` choice: it is baked into the cached instance at initialize,
 * so the same session id presented at a different `?tools=` misses and takes
 * the reconstitute path, which rebuilds from the URL. `none`-auth servers have
 * no key, so they key on `‖exposure‖sid` alone.
 *
 * The api key is enough to key a runtime channel too — `service_channel.api_key_id`
 * is uniquely indexed, so a grant belongs to at most one channel. The
 * `entry.surfaceId` ownership check below is what keeps a session minted on one
 * surface from being replayed against another.
 */
const SESSIONS = new Map<string, SessionEntry>();

function sessionMapKey(
  apiKeyId: string | null,
  exposure: ExposureMode[] | null,
  sessionId: string,
): string {
  return `${apiKeyId ?? ""} ${exposureCacheKey(exposure)} ${sessionId}`;
}

const SESSION_IDLE_TTL_MS = 60 * 60 * 1000; // 1 hour idle eviction
const SESSION_SWEEP_INTERVAL_MS = 5 * 60 * 1000; // best-effort sweep cadence

let lastSweepAt = 0;
function maybeSweepStaleSessions(): void {
  const now = Date.now();
  if (now - lastSweepAt < SESSION_SWEEP_INTERVAL_MS) return;
  lastSweepAt = now;
  for (const [id, entry] of SESSIONS) {
    if (now - entry.lastActive > SESSION_IDLE_TTL_MS) {
      SESSIONS.delete(id);
      void entry.transport.close().catch(() => {});
    }
  }
}

/** Shared CORS preflight response — every MCP route re-exports this as `OPTIONS`. */
export function mcpSurfaceOptions(): Response {
  return mcpOptionsResponse();
}

/**
 * Build the GET/POST/DELETE handler for one MCP surface family. `resolve` turns
 * the route's URL segment plus the request's credential into an authorized
 * surface (or a typed failure); everything after that is shared.
 */
export function createStreamableHttpHandler(
  resolve: (param: string, request: Request) => Promise<McpSurfaceResolution>,
): (request: Request, param: string) => Promise<Response> {
  return async function handle(request: Request, param: string): Promise<Response> {
    maybeSweepStaleSessions();

    const resolved = await resolve(param, request);
    if (!resolved.ok) {
      return wwwAuthenticateError(resolved);
    }

    // The `?tools=` query param is the client's connect-time exposure choice
    // (flat / discovery / code, comma-combinable). A present-but-invalid value
    // is a hard 400 — silently falling back to flat would make a typo
    // indistinguishable from a working code-mode connection.
    const parsedTools = parseToolsParam(new URL(request.url).searchParams.get("tools"));
    if (!parsedTools.ok) {
      return mcpJsonError(400, {
        error: "invalid_tools_param",
        error_description: parsedTools.reason,
      });
    }
    const exposure = parsedTools.modes;
    const exposureSettings = resolved.exposureFor?.(exposure);
    const slug = resolved.slug;

    const sessionHeader = readClientSessionId(request);

    // Parse body once at the top so both the audit prelude and the
    // reconstitute / initialize branches share one decode. The Streamable
    // HTTP transport accepts a pre-parsed body via the `parsedBody` option
    // (when supplied, it skips re-reading the request stream).
    let parsedBody: unknown;
    if (request.method === "POST") {
      try {
        parsedBody = await request.clone().json();
      } catch {
        parsedBody = undefined;
      }
    }
    const toolCall = extractToolCall(parsedBody);

    // OAuth-mode surfaces bypass hot-session caching: every call rebuilds
    // the McpServer via the stateless reconstitute path so each tool call
    // sees its own `ctx.caller`. api_key + none surfaces keep hot sessions
    // (no per-request caller identity).
    const useHotSession = resolved.authMode === "api_key" || resolved.authMode === "none";

    // Identity for observability grouping. Mirrors describeActor's precedence
    // (api key → OAuth sub → surface id) so the Langfuse trace's user matches the
    // audit_log actor_ref for the same call.
    const userRef = resolved.apiKeyId ?? resolved.identity?.sub ?? resolved.surfaceId;

    return tracer.startActiveSpan(
      "mcp.request",
      {
        attributes: {
          "mcp.server.slug": slug,
          "mcp.server.id": resolved.surfaceId,
          "mcp.auth.mode": resolved.authMode,
          "mcp.exposure": exposureCacheKey(exposure) || "default",
          ...(toolCall ? { "mcp.tool.name": toolCall.name } : {}),
          ...(sessionHeader ? { "mcp.session.id": sessionHeader } : {}),
          ...(resolved.identity ? { "mcp.caller.sub": resolved.identity.sub } : {}),
          // Langfuse trace-level mapping (plane 2). The `langfuse.*` attributes are
          // what the LangfuseSpanProcessor reads to populate the trace's session /
          // user and to keep this span past the default LLM-only export filter
          // (see src/lib/otel/bootstrap.ts). `langfuse.session.id` is what makes
          // "look up a session id → see the whole conversation" work in the UI.
          "langfuse.observation.type": "span",
          "langfuse.trace.name": toolCall ? `mcp:${toolCall.name}` : `mcp:${slug}`,
          "langfuse.user.id": userRef,
          ...(sessionHeader ? { "langfuse.session.id": sessionHeader } : {}),
        },
      },
      async (span) => {
        const startedAt = Date.now();
        let response: Response;
        let isReconstitute = false;
        try {
          // Existing session in this process — hot fast path (api_key only).
          const hotKey = sessionHeader
            ? sessionMapKey(resolved.apiKeyId, exposure, sessionHeader)
            : null;
          if (useHotSession && hotKey && SESSIONS.has(hotKey)) {
            const entry = SESSIONS.get(hotKey)!;
            if (entry.surfaceId !== resolved.surfaceId) {
              response = mcpJsonError(404, {
                error: "session does not belong to this server",
              });
            } else {
              entry.lastActive = Date.now();
              response = withMcpCors(
                await entry.transport.handleRequest(
                  request,
                  parsedBody !== undefined ? { parsedBody } : undefined,
                ),
              );
            }
          } else if (sessionHeader || !useHotSession) {
            // Reconstitute path. Always taken for OAuth surfaces (so the
            // caller identity from this request flows into ctx.caller);
            // also taken for static-bearer surfaces when the session id is
            // unknown to this process (after eviction or restart).
            if (sessionHeader && !isValidClientSessionId(sessionHeader)) {
              response = mcpJsonError(400, { error: "invalid Mcp-Session-Id" });
            } else if (!sessionHeader && useHotSession && !isInitializeRequest(parsedBody)) {
              response = mcpJsonError(400, {
                error:
                  "no Mcp-Session-Id header and request is not `initialize`; call initialize first to obtain a session id",
              });
            } else {
              isReconstitute = sessionHeader !== undefined;
              const ctx: ToolContext = {
                mcpServerId: resolved.surfaceId,
                mcpServerSlug: slug,
                publicBaseUrl: loadConfig().PUBLIC_BASE_URL,
                caller: resolved.identity,
                actor: toolActorFor(resolved),
                locale: loadConfig().MCP_DEFAULT_LOCALE,
              };
              const mcpServer = await createMcpServerInstance({
                mcpServerId: resolved.surfaceId,
                ctx,
                access: {
                  apiKeyId: resolved.apiKeyId,
                  identity: resolved.identity,
                  keyCeiling: resolved.keyCeiling,
                },
                sessionId: sessionHeader,
                exposure,
                ...(resolved.resolveTools ? { resolveTools: resolved.resolveTools } : {}),
                ...(exposureSettings ? { exposureSettings } : {}),
              });
              const transport = new WebStandardStreamableHTTPServerTransport({
                // Stateless: no `initialize` enforcement, no session lifecycle. Per
                // the SDK, a stateless transport handles exactly one request — we
                // create a fresh one per call and discard.
                sessionIdGenerator: undefined,
                enableJsonResponse: true,
              });
              if (sessionHeader) {
                // Pre-bind so `extra.sessionId` propagates the client's id into
                // tool callbacks (protocol.js reads `transport.sessionId` directly).
                transport.sessionId = sessionHeader;
              }
              await mcpServer.connect(transport);
              if (isReconstitute) {
                logger.info(
                  { slug, sid: sessionHeader, mode: "stateless-reconstitute" },
                  "mcp session reconstituted (cold)",
                );
              }
              response = withMcpCors(
                await transport.handleRequest(
                  request,
                  parsedBody !== undefined ? { parsedBody } : undefined,
                ),
              );
            }
          } else if (!isInitializeRequest(parsedBody)) {
            // Static-bearer + no session header + not initialize → protocol error.
            response = mcpJsonError(400, {
              error:
                "no Mcp-Session-Id header and request is not `initialize`; call initialize first to obtain a session id",
            });
          } else {
            // Static-bearer initialize → spin a new hot session backed by SESSIONS.
            //
            // Elicitation gate: a server→client `elicitation/create` mid-tool-call
            // only survives over HTTP in SSE response mode (JSON-response mode has
            // no stream controller to push the request onto — it would hang). We
            // flip this session to SSE mode iff the client declared the
            // `elicitation` capability at initialize, so non-eliciting clients keep
            // the unchanged JSON behavior and only opt-in clients pay for streaming.
            // The same condition sets `ctx.supportsElicitation`, which bakes into
            // the materialized tools for this session's lifetime.
            const supportsElicitation = clientDeclaresElicitation(parsedBody);
            const ctx: ToolContext = {
              mcpServerId: resolved.surfaceId,
              mcpServerSlug: slug,
              publicBaseUrl: loadConfig().PUBLIC_BASE_URL,
              caller: null,
              supportsElicitation,
              actor: toolActorFor(resolved),
              locale: loadConfig().MCP_DEFAULT_LOCALE,
            };
            const mcpServer = await createMcpServerInstance({
              mcpServerId: resolved.surfaceId,
              ctx,
              access: {
                apiKeyId: resolved.apiKeyId,
                identity: resolved.identity,
                // Hot sessions cache this instance for the session's lifetime —
                // the ceiling must be baked in here exactly like the
                // reconstitute path, or an api_key session is built unclamped.
                // Same for the model overrides: an override edit reaches an
                // open hot session only after eviction, like ceiling edits.
                keyCeiling: resolved.keyCeiling,
              },
              sessionId: sessionHeader,
              exposure,
              ...(resolved.resolveTools ? { resolveTools: resolved.resolveTools } : {}),
              ...(exposureSettings ? { exposureSettings } : {}),
            });
            const transport = new WebStandardStreamableHTTPServerTransport({
              sessionIdGenerator: () => crypto.randomUUID(),
              enableJsonResponse: !supportsElicitation,
              onsessioninitialized: (sid) => {
                SESSIONS.set(sessionMapKey(resolved.apiKeyId, exposure, sid), {
                  surfaceId: resolved.surfaceId,
                  server: mcpServer,
                  transport,
                  lastActive: Date.now(),
                });
                logger.info({ slug, sid, total: SESSIONS.size }, "mcp session opened");
              },
              onsessionclosed: (sid) => {
                SESSIONS.delete(sessionMapKey(resolved.apiKeyId, exposure, sid));
                logger.info({ slug, sid, total: SESSIONS.size }, "mcp session closed");
              },
            });
            await mcpServer.connect(transport);
            response = withMcpCors(await transport.handleRequest(request, { parsedBody }));
          }
        } finally {
          span.end();
        }

        // Audit. Fire-and-await: recordAudit is fail-open so a DB hiccup
        // can't break the user's call.
        const latencyMs = Date.now() - startedAt;
        const actor = describeActor(resolved.surfaceId, resolved.identity, resolved.apiKeyId);
        const sourceIp = auditSourceIp(request);
        if (isReconstitute) {
          await recordAudit({
            action: "mcp.session.reconstitute",
            actorKind: actor.kind,
            actorRef: actor.ref,
            sessionRef: sessionHeader ?? null,
            targetType: resolved.audit.targetType,
            targetId: resolved.surfaceId,
            params: { ...resolved.audit.extraParams, ...actor.callerParams },
            result: response.ok ? "ok" : "error",
            latencyMs,
            sourceIp,
          });
        }
        if (toolCall) {
          await recordAudit({
            action: "mcp.tool.call",
            actorKind: actor.kind,
            actorRef: actor.ref,
            sessionRef: sessionHeader ?? null,
            targetType: resolved.audit.targetType,
            targetId: resolved.surfaceId,
            toolName: toolCall.name,
            params: {
              arguments: toolCall.arguments,
              ...resolved.audit.extraParams,
              ...actor.callerParams,
            },
            result: response.ok ? "ok" : "error",
            latencyMs,
            sourceIp,
          });
        }
        return response;
      },
    );
  };
}

/**
 * Translate a failed auth resolution into the spec-mandated HTTP response.
 * Maps the verifier's error codes to 401 / 403 + a `WWW-Authenticate:
 * Bearer ...` header carrying `error`, `error_description`, `scope` (for
 * insufficient_scope), `resource`, and `resource_metadata` per RFC 6750
 * + the MCP authorization spec.
 */
function wwwAuthenticateError(failure: McpSurfaceFailure): Response {
  const status = httpStatusForCode(failure.code);
  const parts: string[] = ["Bearer"];
  const pieces: string[] = [];
  if (failure.audience) pieces.push(`resource="${escapeAuthParam(failure.audience)}"`);
  if (failure.code !== "missing_bearer") {
    pieces.push(`error="${failure.code}"`);
    pieces.push(`error_description="${escapeAuthParam(failure.message)}"`);
  }
  if (failure.missingScopes && failure.missingScopes.length > 0) {
    pieces.push(`scope="${escapeAuthParam(failure.missingScopes.join(" "))}"`);
  }
  const prm = failure.resourceMetadataUrl ?? prmUrlForSlug(failure.slug);
  if (prm) pieces.push(`resource_metadata="${prm}"`);
  if (pieces.length > 0) parts.push(pieces.join(", "));
  return mcpJsonError(
    status,
    { error: failure.code, ...(failure.message ? { error_description: failure.message } : {}) },
    { "WWW-Authenticate": parts.join(" ") },
  );
}

function prmUrlForSlug(slug: string | null): string | null {
  if (!slug) return null;
  const base = loadConfig().PUBLIC_BASE_URL.replace(/\/+$/, "");
  return `${base}/.well-known/oauth-protected-resource/mcp/${slug}`;
}

function escapeAuthParam(s: string): string {
  // `WWW-Authenticate` param values are quoted-strings; the rare backslash /
  // quote needs escaping. Newlines aren't legal at all — collapse them.
  return s
    .replace(/[\r\n]+/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"');
}

type ActorDescriptor = {
  kind: ActorKind;
  ref: string;
  callerParams: Record<string, unknown>;
};

function describeActor(
  surfaceId: string,
  identity: CallerIdentity | null,
  apiKeyId: string | null,
): ActorDescriptor {
  // The end-user (subject) params — recorded whenever an identity is present,
  // whether it was asserted via forwarded headers (api_key grants) or verified
  // via JWT (oauth surfaces). This is the per-user audit trail behind a shared
  // grant.
  const callerParams: Record<string, unknown> = {
    mcpServerId: surfaceId,
    ...callerAuditParams(identity),
  };
  // api_key is the accountable credential: even when an end-user is asserted via
  // headers, the grant's key id stays the actor_ref (the subject rides in
  // callerParams). Pure-oauth surfaces have no key, so the verified user IS the
  // actor.
  if (apiKeyId) {
    return { kind: "api-key", ref: apiKeyId, callerParams };
  }
  if (identity) {
    return { kind: "mcp-user", ref: identity.sub, callerParams };
  }
  // Reached for auth_mode='none' servers, where no credential is presented.
  return { kind: "anonymous", ref: surfaceId, callerParams };
}

/**
 * The privileged caller threaded onto `ToolContext.actor` for management tools.
 * api-key → admin authority gated on the grant's explicit `management`
 * capability (threaded here from the resolved ceiling); oauth carries the `sub`
 * but is rejected by the management authz path in v1; `none`-auth servers get
 * `null` (deny → fail safe).
 */
function toolActorFor(resolved: {
  identity: CallerIdentity | null;
  apiKeyId: string | null;
  keyCeiling?: { capabilities: Capability[] | null } | null;
}): ToolCallerActor | null {
  if (resolved.apiKeyId) {
    return {
      kind: "api-key",
      apiKeyId: resolved.apiKeyId,
      capabilities: resolved.keyCeiling?.capabilities ?? null,
    };
  }
  if (resolved.identity) return { kind: "oauth", sub: resolved.identity.sub };
  return null;
}

/**
 * Inspect a parsed JSON-RPC body for a `tools/call` invocation. Returns
 * `null` for any other method (initialize, tools/list, ping, …) or for
 * shapes that don't match the JSON-RPC contract. Read-only — never
 * mutates the body.
 */
function extractToolCall(body: unknown): { name: string; arguments: unknown } | null {
  if (!body || typeof body !== "object") return null;
  const b = body as { method?: unknown; params?: unknown };
  if (b.method !== "tools/call") return null;
  if (!b.params || typeof b.params !== "object") return null;
  const p = b.params as { name?: unknown; arguments?: unknown };
  if (typeof p.name !== "string") return null;
  return { name: p.name, arguments: p.arguments };
}

/**
 * Does this `initialize` request declare the MCP `elicitation` capability? Read
 * from the same parsed body the transport consumes — never mutated. Presence of
 * the key (even an empty object) signals form-mode elicitation support per the
 * spec; the tool that elicits re-checks via `getClientCapabilities()` and wraps
 * the roundtrip in try/catch, so a false positive degrades gracefully.
 */
function clientDeclaresElicitation(body: unknown): boolean {
  if (!isInitializeRequest(body)) return false;
  const caps = (body as { params?: { capabilities?: { elicitation?: unknown } } }).params
    ?.capabilities;
  return caps?.elicitation !== undefined && caps?.elicitation !== null;
}

/**
 * Read the `Mcp-Session-Id` request header, tolerating the case where a
 * client (or an intermediary) sends the header more than once. Per RFC 9110
 * repeated headers are folded into a single comma-joined value, so a client
 * that attaches the same session id twice arrives here as `"<id>, <id>"` —
 * which would otherwise fail `isValidClientSessionId` (no comma/space allowed)
 * and 400 the whole call. Collapse identical repeats to the single value;
 * leave genuinely-conflicting ids untouched so they still fail validation.
 */
function readClientSessionId(request: Request): string | undefined {
  const raw = request.headers.get("mcp-session-id");
  if (raw === null) return undefined;
  if (!raw.includes(",")) return raw;
  const parts = raw.split(",").map((p) => p.trim());
  const distinct = new Set(parts.filter((p) => p.length > 0));
  // All copies agree → use the one id. Disagreement (or empties) → return the
  // raw value so isValidClientSessionId rejects it as before.
  return distinct.size === 1 ? [...distinct][0] : raw;
}

/**
 * Validate a client-supplied `Mcp-Session-Id` before we let it shape tool
 * behavior. The header is opaque to the protocol but lands in S3 storage
 * keys, log lines, and tool responses — bound the length and shape.
 */
function isValidClientSessionId(value: string): boolean {
  if (value.length === 0 || value.length > 200) return false;
  // Printable ASCII only — no control chars, no path/quote characters that
  // could trip downstream loggers, storage-key formatters, or JSON callers.
  return /^[A-Za-z0-9._\-:]+$/.test(value);
}
