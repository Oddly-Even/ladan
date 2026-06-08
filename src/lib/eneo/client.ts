/**
 * Minimal, defensive client for Eneo's admin REST API (`/api/v1/...`),
 * authenticated with the operator-pasted service key in the `X-API-Key`
 * header. Mirrors `src/lib/openwebui/client.ts` in spirit: keep request /
 * response shapes loose (Eneo's are versioned and carry many fields we don't
 * touch), name only what pairing uses, and round-trip the rest.
 *
 * Only the surface pairing needs is implemented — registering a remote MCP
 * server, enabling it for the tenant with a bearer credential, syncing +
 * approving its tools, listing, and deleting. Eneo speaks native MCP over
 * Streamable HTTP, so (unlike OpenWebUI) there is no OpenAPI tool-server,
 * bridge tool, or valve surface to drive.
 *
 * The base URL + service key come from a decrypted `eneo_connection` row
 * (`src/lib/eneo/connection.ts`), loaded at command time.
 *
 * Source: live Eneo OpenAPI at `/openapi.json` (paths + request/response
 * schemas verified against a running instance).
 */

/** A registered MCP server as Eneo returns it (Eneo's `MCPServerPublic`). Loose. */
export type EneoMcpServer = {
  id: string;
  name?: string;
  http_url?: string;
  http_auth_type?: string;
  has_credentials?: boolean;
  [key: string]: unknown;
};

/** Body for `createMcpServer` — Eneo's `MCPServerCreate`. */
export type EneoMcpServerCreate = {
  name: string;
  http_url: string;
  /** "none" | "bearer". Pairing always uses "bearer" (the Ladan callback key). */
  http_auth_type: "none" | "bearer";
  description?: string;
  /**
   * The auth credential dict Eneo uses for its create-time connection probe
   * (despite the "schema" name, the service reads it as credentials —
   * `auth_credentials.get("token")`). Pass `{ token }` so the probe authenticates;
   * the persisted tenant credential is set separately via `setMcpServerSettings`.
   */
  http_auth_config_schema?: Record<string, unknown> | null;
  /**
   * Forward end-user identity headers (`X-Eneo-User-*` / `-Role` / `-Tenant-*`)
   * to this remote server (Eneo PR #464). Older Eneo builds without the column
   * ignore the field (pydantic drops unknown keys), so it is safe to always send.
   */
  forward_identity?: boolean;
};

/** Eneo's `MCPServerCreateResponse` — `{ server, connection }`. */
export type EneoMcpServerCreateResult = {
  server: EneoMcpServer;
  /** Eneo probes the remote on create; this reports that probe (not the approval state). */
  connection?: { success?: boolean; tools_discovered?: number; error_message?: string | null };
};

/**
 * Body for `updateMcpServer` — Eneo's `MCPServerUpdate` (partial). Pairing
 * pushes the full desired state on every re-pair so the Eneo registration
 * converges (renamed servers, moved URL, refreshed credential). The token must
 * be re-sent because Ladan re-mints the callback key each pair — Eneo's update
 * re-probes with the supplied credential, falling back to its stale stored one.
 */
export type EneoMcpServerUpdate = {
  name?: string;
  http_url?: string;
  http_auth_type?: "none" | "bearer";
  description?: string;
  http_auth_config_schema?: Record<string, unknown> | null;
  /** Forward end-user identity headers to this server (Eneo PR #464). See create body. */
  forward_identity?: boolean;
};

/** Eneo's `MCPServerToolSyncResponse` — the pending changeset after a sync. */
export type EneoToolSyncResult = {
  has_pending_changes?: boolean;
  new_tools?: unknown[];
  changed_tools?: unknown[];
  removed_tools?: unknown[];
  unchanged_count?: number;
  [key: string]: unknown;
};

export class EneoApiError extends Error {
  readonly status: number;
  readonly body: string;
  constructor(status: number, body: string, path: string) {
    super(`Eneo API ${status} for ${path}: ${body.slice(0, 500)}`);
    this.name = "EneoApiError";
    this.status = status;
    this.body = body;
  }
}

export type EneoClient = {
  /** GET `/mcp-servers/` — all MCP servers registered in the tenant catalog. */
  listMcpServers(): Promise<EneoMcpServer[]>;
  /** POST `/mcp-servers/` — register a remote MCP server (global, admin). */
  createMcpServer(body: EneoMcpServerCreate): Promise<EneoMcpServerCreateResult>;
  /**
   * POST `/mcp-servers/{id}/` — update a registered server (partial). Re-probes
   * the remote; a failed probe is a 4xx (this throws). Returns the updated server.
   */
  updateMcpServer(id: string, body: EneoMcpServerUpdate): Promise<EneoMcpServer>;
  /**
   * POST `/mcp-servers/settings/{id}/` — enable the server for the tenant and
   * store its credential. The bearer token goes in `env_vars.token`.
   */
  setMcpServerSettings(id: string, envVars: Record<string, unknown>): Promise<void>;
  /** POST `/mcp-servers/{id}/tools/sync/` — fetch the remote's tools/list. */
  syncTools(id: string): Promise<EneoToolSyncResult>;
  /** POST `/mcp-servers/{id}/tools/review/approve-all/` — approve all pending. */
  approveAllTools(id: string): Promise<void>;
  /** DELETE `/mcp-servers/{id}/` — remove a registered server (no-op on 404). */
  deleteMcpServer(id: string): Promise<void>;
};

export function createEneoClient(conn: { baseUrl: string; apiKey: string }): EneoClient {
  const base = conn.baseUrl.replace(/\/+$/, "");

  async function call(
    path: string,
    init: { method: "GET" | "POST" | "DELETE"; body?: unknown } = { method: "GET" },
  ): Promise<unknown> {
    const res = await fetch(`${base}/api/v1${path}`, {
      method: init.method,
      headers: {
        "x-api-key": conn.apiKey,
        accept: "application/json",
        ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    const text = await res.text();
    if (!res.ok) throw new EneoApiError(res.status, text, path);
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      throw new EneoApiError(res.status, `non-JSON response: ${text}`, path);
    }
  }

  /** Eneo list endpoints variously return a bare array, `{items}`, or `{data}`. */
  function asServerArray(value: unknown): EneoMcpServer[] {
    if (Array.isArray(value)) return value as EneoMcpServer[];
    const obj = value as { items?: unknown; data?: unknown } | null;
    if (obj && Array.isArray(obj.items)) return obj.items as EneoMcpServer[];
    if (obj && Array.isArray(obj.data)) return obj.data as EneoMcpServer[];
    return [];
  }

  return {
    async listMcpServers() {
      return asServerArray(await call("/mcp-servers/"));
    },
    async createMcpServer(body) {
      return (await call("/mcp-servers/", {
        method: "POST",
        body,
      })) as EneoMcpServerCreateResult;
    },
    async updateMcpServer(id, body) {
      return (await call(`/mcp-servers/${encodeURIComponent(id)}/`, {
        method: "POST",
        body,
      })) as EneoMcpServer;
    },
    async setMcpServerSettings(id, envVars) {
      await call(`/mcp-servers/settings/${encodeURIComponent(id)}/`, {
        method: "POST",
        body: { env_vars: envVars },
      });
    },
    async syncTools(id) {
      return (await call(`/mcp-servers/${encodeURIComponent(id)}/tools/sync/`, {
        method: "POST",
      })) as EneoToolSyncResult;
    },
    async approveAllTools(id) {
      await call(`/mcp-servers/${encodeURIComponent(id)}/tools/review/approve-all/`, {
        method: "POST",
      });
    },
    async deleteMcpServer(id) {
      try {
        await call(`/mcp-servers/${encodeURIComponent(id)}/`, { method: "DELETE" });
      } catch (err) {
        if (err instanceof EneoApiError && err.status === 404) return;
        throw err;
      }
    },
  };
}
