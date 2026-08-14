/**
 * The derived OpenWebUI-admin surface — `/mcp/openwebui-admin/{connectionId}`.
 *
 * Mirrors the runtime-channel pattern: no `mcp_server` row, no template. The
 * URL segment IS the `openwebui_connection` id, and the tool surface (one tool
 * per `OPENWEBUI_OPS` entry, bound to that connection) is derived at request
 * time. Replaces the per-connection `openwebui-models` template servers
 * (deleted by migration 0164) — the integration page reveals this URL instead
 * of minting a row.
 *
 * Auth: `api_key`, exactly like the system mounts — any mcp-surface bearer
 * authenticates, and the explicit-only `openwebui_admin` capability decides
 * whether the ops materialize for that grant (an unscoped grant sees nothing).
 * The REST/OpenAPI projection serves the same surface for OpenWebUI itself,
 * which speaks OpenAPI tool servers, not MCP.
 *
 * Source: docs/openwebui.md, docs/runtime-endpoint.md (the consolidation).
 */
import { getConnectionPublic } from "@/lib/openwebui/connection";
import { OPENWEBUI_OPS } from "@/lib/openwebui/ops";
import { OPENWEBUI_OP_KIND } from "@/lib/mcp/tools/openwebui/types";
import { authenticateApiKeyBearer } from "@/lib/mcp/mcp-servers";
import { buildToolDefinitions } from "@/lib/mcp/templates/materialize";
import type { TemplateToolDef } from "@/lib/mcp/templates/types";
import type { CreateMcpServerOptions } from "@/lib/mcp/server";
import type { McpSurfaceResolution } from "@/lib/mcp/streamable-http-handler";
import { mcpJsonError } from "@/lib/mcp/cors";
import { httpStatusForCode } from "@/lib/auth/oauth/types";
import type { RestProjectionResolution } from "@/lib/mcp/rest-projection";
import { loadConfig } from "@/lib/config";

export const OPENWEBUI_ADMIN_SLUG = "openwebui-admin";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function adminToolResolver(
  connectionId: string,
): NonNullable<CreateMcpServerOptions["resolveTools"]> {
  return async (ctx, toolDeps) => {
    const defs: TemplateToolDef[] = OPENWEBUI_OPS.map((op) => ({
      kind: OPENWEBUI_OP_KIND,
      op: op.name,
      name: op.name,
      title: op.title,
      description: op.description,
      connectionId,
    }));
    return buildToolDefinitions(defs, ctx, toolDeps, {
      scopeSuffix: "",
      overrideFor: () => undefined,
    });
  };
}

/**
 * Resolve the MCP surface for a connection id + request. Unknown ids and bad
 * bearers fail with the same `invalid_token` shape so the endpoint never
 * confirms which connection ids exist.
 */
export async function resolveOpenwebuiAdminSurface(
  connectionId: string,
  request: Request,
): Promise<McpSurfaceResolution> {
  const invalid: McpSurfaceResolution = {
    ok: false,
    code: "invalid_token",
    message: "unknown connection",
    audience: null,
    slug: null,
    resourceMetadataUrl: null,
  };
  if (!UUID_RE.test(connectionId)) return invalid;
  const connection = await getConnectionPublic(connectionId);
  if (!connection) return invalid;

  const auth = await authenticateApiKeyBearer(request, OPENWEBUI_ADMIN_SLUG);
  if (!auth.ok) {
    return {
      ok: false,
      code: auth.code,
      message: auth.message,
      audience: null,
      slug: null,
      resourceMetadataUrl: null,
    };
  }

  return {
    ok: true,
    // The connection row id is the surface identity — attribution and the
    // discovery Redis namespace key on it, like a channel id does.
    surfaceId: connection.id,
    slug: OPENWEBUI_ADMIN_SLUG,
    authMode: "api_key",
    apiKeyId: auth.apiKeyId,
    identity: null,
    keyCeiling: auth.keyCeiling,
    resolveTools: adminToolResolver(connection.id),
    // Same default the openwebui-models template declared: discovery with the
    // orientation tool pinned.
    exposureFor: (requested) => ({ modes: requested ?? ["discovery"], pinned: ["list_models"] }),
    audit: {
      targetType: "openwebui_connection",
      extraParams: { connectionId: connection.id },
    },
  };
}

/** The REST/OpenAPI projection resolution for the same surface. */
export async function resolveOpenwebuiAdminRestProjection(
  connectionId: string,
  request: Request,
): Promise<RestProjectionResolution> {
  const resolved = await resolveOpenwebuiAdminSurface(connectionId, request);
  if (!resolved.ok) {
    const status = httpStatusForCode(resolved.code);
    const headers =
      resolved.code === "missing_bearer" ? { "WWW-Authenticate": "Bearer" } : undefined;
    return { ok: false, response: mcpJsonError(status, { error: resolved.code }, headers) };
  }
  const base = loadConfig().PUBLIC_BASE_URL.replace(/\/+$/, "");
  return {
    ok: true,
    ctx: {
      surfaceId: resolved.surfaceId,
      slug: resolved.slug,
      name: "OpenWebUI admin",
      description: "",
      basePath: `${base}/mcp/${OPENWEBUI_ADMIN_SLUG}/${connectionId}`,
      authMode: "api_key",
      apiKeyId: resolved.apiKeyId,
      identity: resolved.identity,
      keyCeiling: resolved.keyCeiling,
      resolveTools: resolved.resolveTools!,
      auditTargetType: "openwebui_connection",
    },
  };
}
