/**
 * MCP streamable-HTTP endpoint per MCP server.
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
 *   - DELETE removes a hot session from the map.
 *   - The idle-TTL sweep evicts dead sessions so the map can't grow
 *     unbounded; the reconstitute path catches any subsequent requests
 *     for evicted ids.
 *
 * Cross-origin concerns:
 *   - CORS preflight via the shared helpers in `src/lib/mcp/cors.ts`.
 *   - Bearer auth runs here (not in proxy.ts) so the proxy import graph
 *     stays light. We re-check bearer-vs-session-server matching on every
 *     request so an attacker can't hijack a session id from server A and
 *     replay it against server B.
 *
 * Audit:
 *   - Every `tools/call` JSON-RPC request lands in `audit_log` as
 *     `mcp.tool.call`. Arguments are redacted before storage.
 *   - The reconstitute branch additionally writes a
 *     `mcp.session.reconstitute` row so incident timelines show that a
 *     supposedly-extinct session id was rehydrated.
 */
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { resolveMcpServerForRequest, type ResolveMcpServerFailure } from "@/lib/mcp/mcp-servers";
import { createMcpServerInstance } from "@/lib/mcp/server";
import { mcpJsonError, mcpOptionsResponse, withMcpCors } from "@/lib/mcp/cors";
import { loadConfig } from "@/lib/config";
import { logger } from "@/lib/logger";
import { tracer } from "@/lib/otel";
import { recordAudit } from "@/lib/audit/recorder";
import { auditSourceIp } from "@/lib/audit/source-ip";
import { httpStatusForCode } from "@/lib/auth/oauth/types";
import type { CallerIdentity } from "@/lib/auth/oauth/types";
import type { ActorKind } from "@/lib/audit/types";
import type { ToolContext } from "@/lib/mcp/templates/types";
import type { ToolCallerActor } from "@/lib/auth/authz-context";

export const dynamic = "force-dynamic";

type SessionEntry = {
  mcpServerId: string;
  server: McpServer;
  transport: WebStandardStreamableHTTPServerTransport;
  lastActive: number;
};

/**
 * Process-local session map. Single-tenant deployments run one Next.js
 * instance, so a Map is fine; if we ever scale horizontally this would
 * need Redis or sticky routing.
 */
const SESSIONS = new Map<string, SessionEntry>();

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

export function OPTIONS(): Response {
  return mcpOptionsResponse();
}

async function handle(
  request: Request,
  { params }: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await params;
  maybeSweepStaleSessions();

  const resolved = await resolveMcpServerForRequest(slug, request);
  if (!resolved.ok) {
    return wwwAuthenticateError(resolved);
  }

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

  // OAuth-mode servers bypass hot-session caching: every call rebuilds
  // the McpServer via the stateless reconstitute path so each tool call
  // sees its own `ctx.caller`. api_key + none servers keep hot sessions
  // (no per-request caller identity).
  const useHotSession = resolved.authMode === "api_key" || resolved.authMode === "none";

  // Identity for observability grouping. Mirrors describeActor's precedence
  // (api key → OAuth sub → server id) so the Langfuse trace's user matches the
  // audit_log actor_ref for the same call.
  const userRef = resolved.apiKeyId ?? resolved.identity?.sub ?? resolved.id;

  return tracer.startActiveSpan(
    "mcp.request",
    {
      attributes: {
        "mcp.server.slug": slug,
        "mcp.server.id": resolved.id,
        "mcp.auth.mode": resolved.authMode,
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
        if (useHotSession && sessionHeader && SESSIONS.has(sessionHeader)) {
          const entry = SESSIONS.get(sessionHeader)!;
          if (entry.mcpServerId !== resolved.id) {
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
          // Reconstitute path. Always taken for OAuth servers (so the
          // caller identity from this request flows into ctx.caller);
          // also taken for static-bearer servers when the session id is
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
              mcpServerId: resolved.id,
              mcpServerSlug: slug,
              publicBaseUrl: loadConfig().PUBLIC_BASE_URL,
              caller: resolved.identity,
              actor: toolActorFor(resolved),
              locale: loadConfig().MCP_DEFAULT_LOCALE,
            };
            const mcpServer = await createMcpServerInstance({
              mcpServerId: resolved.id,
              ctx,
              access: { apiKeyId: resolved.apiKeyId, identity: resolved.identity },
              sessionId: sessionHeader,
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
            mcpServerId: resolved.id,
            mcpServerSlug: slug,
            publicBaseUrl: loadConfig().PUBLIC_BASE_URL,
            caller: null,
            supportsElicitation,
            actor: toolActorFor(resolved),
            locale: loadConfig().MCP_DEFAULT_LOCALE,
          };
          const mcpServer = await createMcpServerInstance({
            mcpServerId: resolved.id,
            ctx,
            access: { apiKeyId: resolved.apiKeyId, identity: resolved.identity },
            sessionId: sessionHeader,
          });
          const transport = new WebStandardStreamableHTTPServerTransport({
            sessionIdGenerator: () => crypto.randomUUID(),
            enableJsonResponse: !supportsElicitation,
            onsessioninitialized: (sid) => {
              SESSIONS.set(sid, {
                mcpServerId: resolved.id,
                server: mcpServer,
                transport,
                lastActive: Date.now(),
              });
              logger.info({ slug, sid, total: SESSIONS.size }, "mcp session opened");
            },
            onsessionclosed: (sid) => {
              SESSIONS.delete(sid);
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
      const actor = describeActor(resolved.id, resolved.identity, resolved.apiKeyId);
      const sourceIp = auditSourceIp(request);
      if (isReconstitute) {
        await recordAudit({
          action: "mcp.session.reconstitute",
          actorKind: actor.kind,
          actorRef: actor.ref,
          sessionRef: sessionHeader ?? null,
          targetType: "mcp_server",
          targetId: resolved.id,
          params: { slug, ...actor.callerParams },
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
          targetType: "mcp_server",
          targetId: resolved.id,
          toolName: toolCall.name,
          params: { arguments: toolCall.arguments, ...actor.callerParams },
          result: response.ok ? "ok" : "error",
          latencyMs,
          sourceIp,
        });
      }
      return response;
    },
  );
}

/**
 * Translate a failed auth resolution into the spec-mandated HTTP response.
 * Maps the verifier's error codes to 401 / 403 + a `WWW-Authenticate:
 * Bearer ...` header carrying `error`, `error_description`, `scope` (for
 * insufficient_scope), `resource`, and `resource_metadata` per RFC 6750
 * + the MCP authorization spec.
 */
function wwwAuthenticateError(failure: ResolveMcpServerFailure): Response {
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
  if (failure.slug) {
    const base = loadConfig().PUBLIC_BASE_URL.replace(/\/+$/, "");
    pieces.push(
      `resource_metadata="${base}/.well-known/oauth-protected-resource/mcp/${failure.slug}"`,
    );
  }
  if (pieces.length > 0) parts.push(pieces.join(", "));
  return mcpJsonError(
    status,
    { error: failure.code, ...(failure.message ? { error_description: failure.message } : {}) },
    { "WWW-Authenticate": parts.join(" ") },
  );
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
  mcpServerId: string,
  identity: CallerIdentity | null,
  apiKeyId: string | null,
): ActorDescriptor {
  if (identity) {
    return {
      kind: "mcp-user",
      ref: identity.sub,
      callerParams: {
        callerSub: identity.sub,
        callerEmail: identity.email,
        callerName: identity.name,
        callerPreferredUsername: identity.preferredUsername,
        idpIssuer: identity.issuer,
        mcpServerId,
        scopes: identity.scopes,
      },
    };
  }
  if (apiKeyId) {
    return { kind: "api-key", ref: apiKeyId, callerParams: { mcpServerId } };
  }
  // Reached for auth_mode='none' servers, where no credential is presented.
  return { kind: "anonymous", ref: mcpServerId, callerParams: { mcpServerId } };
}

/**
 * The privileged caller threaded onto `ToolContext.actor` for management tools.
 * api-key → admin authority (a key granted access to the management server is
 * itself an admin grant); oauth carries the `sub` but is rejected by the
 * management authz path in v1; `none`-auth servers get `null` (deny → fail safe).
 */
function toolActorFor(resolved: {
  identity: CallerIdentity | null;
  apiKeyId: string | null;
}): ToolCallerActor | null {
  if (resolved.apiKeyId) return { kind: "api-key", apiKeyId: resolved.apiKeyId };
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
 * Validate a client-supplied `Mcp-Session-Id` before we let it shape tool
 * behavior. The header is opaque to the protocol but lands in S3 storage
 * keys, log lines, and tool responses — bound the length and shape.
 */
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

function isValidClientSessionId(value: string): boolean {
  if (value.length === 0 || value.length > 200) return false;
  // Printable ASCII only — no control chars, no path/quote characters that
  // could trip downstream loggers, storage-key formatters, or JSON callers.
  return /^[A-Za-z0-9._\-:]+$/.test(value);
}

export { handle as GET, handle as POST, handle as DELETE };
