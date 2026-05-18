/**
 * `/api/files` — protocol-agnostic file storage service. The URL we return
 * is what hosts persist; they don't need to know that file-workbench MCP
 * tools are the eventual consumer.
 *
 * Two auth shapes:
 *   1. **Per-MCP-server bearer** — the same token used for `/mcp/{slug}`.
 *      Slug-less: the bearer alone identifies the owning server. Used by
 *      MCP clients that already hold the token (Claude Workspace, etc.).
 *   2. **`ADMIN_SECRET` + `X-Mcp-Server: <slug>` header** — static creds,
 *      the slug names which file-workbench server owns the file. Used by
 *      hosts (e.g. eneo) that want stable env-driven config independent
 *      of the MCP server's bearer lifecycle.
 *
 * `Mcp-Session-Id` header (optional):
 *   - **Present**: session-scoped + ephemeral (TTL from template params).
 *     Visible only to the matching MCP session.
 *   - **Absent**: host-scoped + permanent. No TTL. Visible from any session
 *     under the same MCP server. This is the storage-less-host pattern
 *     (eneo POSTs on user upload, persists the `url`, references from many
 *     chats over time).
 */
import { matchesAdminBearer } from "@/lib/auth/admin-guard";
import { loadConfig } from "@/lib/config";
import {
  findUniqueTemplateServer,
  loadMcpServerBySlug,
  resolveMcpServerByBearerOnly,
} from "@/lib/mcp/mcp-servers";
import { performMcpUpload, McpUploadError } from "@/lib/files/mcp-upload";
import { mcpJsonError, mcpOptionsResponse, withMcpCors } from "@/lib/mcp/cors";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

const BEARER_PREFIX = "Bearer ";

export function OPTIONS(): Response {
  return mcpOptionsResponse();
}

async function resolveAuth(
  request: Request,
  log: typeof logger,
): Promise<{ ok: true; slug: string } | { ok: false; response: Response }> {
  const auth = request.headers.get("authorization") ?? "";
  if (!auth.startsWith(BEARER_PREFIX)) {
    log.warn(
      { stage: "auth", reason: "missing-bearer" },
      "/api/files rejected: no Authorization header",
    );
    return {
      ok: false,
      response: mcpJsonError(401, {
        error:
          "missing bearer — supply ADMIN_SECRET (with `X-Mcp-Server: <slug>` header) or the per-MCP-server bearer (slug resolved from the token).",
      }),
    };
  }
  const token = auth.slice(BEARER_PREFIX.length).trim();

  if (matchesAdminBearer(token)) {
    // Resolve which file-workbench server owns this upload. Priority:
    //   1. `X-Mcp-Server` header — explicit per-request override.
    //   2. `FILE_STORAGE_DEFAULT_SERVER_SLUG` env — deployment default.
    //   3. Auto-detect — if the deployment has exactly one file-workbench
    //      server, route there. Multi-server deployments must explicitly
    //      disambiguate via header or env.
    const headerSlug = request.headers.get("x-mcp-server")?.trim();
    const defaultSlug = loadConfig().FILE_STORAGE_DEFAULT_SERVER_SLUG;
    let slug = headerSlug && headerSlug.length > 0 ? headerSlug : defaultSlug;
    const resolutionSource: "header" | "env" | "auto-detect" = headerSlug
      ? "header"
      : defaultSlug
        ? "env"
        : "auto-detect";

    if (!slug) {
      const unique = await findUniqueTemplateServer("file-workbench");
      if (unique.count === 1) {
        slug = unique.slug;
      } else {
        log.warn(
          { stage: "auth", reason: "ambiguous-or-no-server", uniqueLookup: unique },
          unique.count === 0
            ? "/api/files rejected: admin bearer but no file-workbench MCP server registered"
            : "/api/files rejected: multiple file-workbench MCP servers — disambiguate with X-Mcp-Server or FILE_STORAGE_DEFAULT_SERVER_SLUG",
        );
        return {
          ok: false,
          response: mcpJsonError(400, {
            error:
              unique.count === 0
                ? "no file-workbench MCP server is registered — create one via the operator UI before uploading."
                : "multiple file-workbench MCP servers registered — set `X-Mcp-Server: <slug>` header or `FILE_STORAGE_DEFAULT_SERVER_SLUG` env to pick which one owns this upload.",
          }),
        };
      }
    }

    log.info(
      {
        stage: "auth",
        authShape: "admin",
        resolutionSource,
        resolvedSlug: slug,
      },
      "/api/files admin-bearer path",
    );
    const server = await loadMcpServerBySlug(slug);
    if (!server) {
      log.warn(
        { stage: "auth", reason: "slug-not-found", slug },
        "/api/files rejected: MCP server slug not found",
      );
      return {
        ok: false,
        response: mcpJsonError(404, { error: `MCP server "${slug}" not found` }),
      };
    }
    return { ok: true, slug: server.slug };
  }

  const found = await resolveMcpServerByBearerOnly(token);
  if (!found) {
    log.warn(
      { stage: "auth", reason: "invalid-bearer" },
      "/api/files rejected: token is neither ADMIN_SECRET nor any MCP server's bearer",
    );
    return {
      ok: false,
      response: mcpJsonError(401, {
        error:
          "invalid bearer — supply ADMIN_SECRET (with `X-Mcp-Server: <slug>` header) or the per-MCP-server bearer.",
      }),
    };
  }
  log.info(
    { stage: "auth", authShape: "mcp-server", slug: found.slug },
    "/api/files mcp-bearer path",
  );
  return { ok: true, slug: found.slug };
}

export async function POST(request: Request): Promise<Response> {
  const sessionHeader = request.headers.get("mcp-session-id")?.trim();
  const log = logger.child({
    route: "POST /api/files",
    sessionId: sessionHeader && sessionHeader.length > 0 ? sessionHeader : null,
    contentType: request.headers.get("content-type") ?? null,
    contentLength: request.headers.get("content-length") ?? null,
  });
  log.info("file upload received");

  const auth = await resolveAuth(request, log);
  if (!auth.ok) return auth.response;

  const sessionId = sessionHeader && sessionHeader.length > 0 ? sessionHeader : undefined;

  let form: FormData;
  try {
    form = await request.formData();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log.warn(
      { stage: "multipart-parse", err: message },
      "/api/files rejected: multipart parse failed",
    );
    return mcpJsonError(400, { error: `invalid multipart/form-data: ${message}` });
  }

  // Snapshot the form for diagnostic visibility — what fields the client
  // actually sent. We don't log file bytes, just keys + the "file" field's
  // metadata (name/size/type).
  const fieldKeys: string[] = [];
  for (const key of form.keys()) fieldKeys.push(key);
  const fileField = form.get("file");
  if (!(fileField instanceof File)) {
    log.warn(
      {
        stage: "field-validation",
        reason: "missing-file-field",
        fieldKeys,
        fileType: typeof fileField,
      },
      "/api/files rejected: `file` form field missing or not a File",
    );
    return mcpJsonError(400, { error: "missing `file` form field (multipart/form-data)" });
  }
  log.info(
    {
      stage: "field-validation",
      slug: auth.slug,
      fieldKeys,
      file: {
        name: fileField.name,
        type: fileField.type || null,
        size: fileField.size,
      },
    },
    "/api/files multipart parsed",
  );

  try {
    const result = await performMcpUpload(auth.slug, sessionId, fileField);
    log.info(
      {
        stage: "complete",
        file_id: result.file_id,
        url: result.url,
        scope: sessionId ? "session" : "host",
      },
      "/api/files upload accepted",
    );
    return withMcpCors(
      new Response(JSON.stringify(result), {
        status: 202,
        headers: { "content-type": "application/json" },
      }),
    );
  } catch (err) {
    if (err instanceof McpUploadError) {
      log.warn(
        {
          stage: "perform-upload",
          status: err.status,
          err: err.message,
          extra: err.extra ?? null,
        },
        "/api/files rejected by performMcpUpload",
      );
      return withMcpCors(
        new Response(JSON.stringify({ error: err.message, ...(err.extra ?? {}) }), {
          status: err.status,
          headers: { "content-type": "application/json" },
        }),
      );
    }
    log.error({ stage: "perform-upload", err }, "/api/files unhandled error");
    throw err;
  }
}
