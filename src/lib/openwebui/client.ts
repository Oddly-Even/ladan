/**
 * Minimal, defensive client for OpenWebUI's admin model-management API
 * (`/api/v1/models/...`). These routes are marked "experimental" upstream and
 * their request/response shapes have shifted between versions, so this client
 * keeps types loose (pass-through `meta` / `params` objects) and treats the
 * model object as an opaque bag it round-trips rather than a strict schema.
 *
 * `updateModel` does GET → deep-merge the caller's partial → POST, because the
 * update endpoint is a full replace: a bare POST of only the changed fields
 * would wipe everything else on the preset.
 *
 * The base URL + token come from a decrypted `openwebui_connection` row
 * (`src/lib/openwebui/connection.ts`), loaded at tool-call time.
 */

/** A workspace model preset. Loose by design — see the file header. */
export type OpenWebUiModel = {
  id: string;
  name?: string;
  base_model_id?: string | null;
  meta?: Record<string, unknown>;
  params?: Record<string, unknown>;
  access_control?: unknown;
  is_active?: boolean;
  [key: string]: unknown;
};

/**
 * One entry in OpenWebUI's `TOOL_SERVER_CONNECTIONS` admin config — an OpenAPI
 * (or MCP) tool server. Matches OpenWebUI's `ToolServerConnection`, which is
 * `extra='allow'`, so we keep it loose and round-trip unknown fields on upsert.
 */
export type OpenWebUiToolServer = {
  url: string;
  path: string;
  /** `openapi` (default) or `mcp`. */
  type?: string | null;
  auth_type?: string | null;
  key?: string | null;
  config?: Record<string, unknown> | null;
  info?: Record<string, unknown> | null;
  [key: string]: unknown;
};

/**
 * An OpenWebUI tool (the native Python tool the bridge is pushed as). Loose for
 * the same reason as the model shape — only the fields pairing touches are named.
 */
export type OpenWebUiTool = {
  id: string;
  name?: string;
  content?: string;
  meta?: Record<string, unknown>;
  [key: string]: unknown;
};

export class OpenWebUiApiError extends Error {
  readonly status: number;
  readonly body: string;
  constructor(status: number, body: string, path: string) {
    super(`OpenWebUI API ${status} for ${path}: ${body.slice(0, 500)}`);
    this.name = "OpenWebUiApiError";
    this.status = status;
    this.body = body;
  }
}

export type OpenWebUiClient = {
  listModels(): Promise<OpenWebUiModel[]>;
  listBaseModels(): Promise<OpenWebUiModel[]>;
  getModel(id: string): Promise<OpenWebUiModel>;
  createModel(body: Partial<OpenWebUiModel>): Promise<OpenWebUiModel>;
  /** Partial fields are deep-merged onto the current preset, then POSTed back. */
  updateModel(id: string, patch: DeepPartial<OpenWebUiModel>): Promise<OpenWebUiModel>;
  deleteModel(id: string): Promise<unknown>;
  toggleModel(id: string): Promise<OpenWebUiModel>;

  // --- Pairing: tool-server registration (configs/tool_servers) ---
  /** Current `TOOL_SERVER_CONNECTIONS` list. */
  getToolServers(): Promise<OpenWebUiToolServer[]>;
  /** Replace `TOOL_SERVER_CONNECTIONS` with `servers`; returns the persisted list. */
  setToolServers(servers: OpenWebUiToolServer[]): Promise<OpenWebUiToolServer[]>;

  // --- Pairing: bridge tool (tools/*) ---
  listTools(): Promise<OpenWebUiTool[]>;
  /** Returns null when no tool with that id exists (404). */
  getTool(id: string): Promise<OpenWebUiTool | null>;
  /** Full create — OpenWebUI's `ToolForm` (id, name, content, meta). */
  createTool(body: OpenWebUiToolCreate): Promise<OpenWebUiTool>;
  /** Full replace — the update endpoint takes a complete `ToolForm`, not a partial. */
  updateTool(id: string, body: OpenWebUiToolCreate): Promise<OpenWebUiTool>;
  /** Set the tool's valve values; OpenWebUI filters nulls + drops unset fields. */
  setToolValves(id: string, valves: Record<string, unknown>): Promise<unknown>;
  /** Delete a tool by id (no-op-safe: a 404 is swallowed). */
  deleteTool(id: string): Promise<void>;

  // --- Pairing: server config (configs/export|import) ---
  exportConfig(): Promise<Record<string, unknown>>;
  /** Merge-import a partial config (e.g. `ENABLE_FORWARD_USER_INFO_HEADERS`). */
  importConfig(config: Record<string, unknown>): Promise<unknown>;
};

/** Body for `createTool` / `updateTool` — OpenWebUI's `ToolForm`. */
export type OpenWebUiToolCreate = {
  id: string;
  name: string;
  content: string;
  meta: { description?: string | null; manifest?: Record<string, unknown> };
};

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends Record<string, unknown> ? DeepPartial<T[K]> : T[K];
};

export function createOpenWebUiClient(conn: { baseUrl: string; token: string }): OpenWebUiClient {
  const base = conn.baseUrl.replace(/\/+$/, "");

  async function call(
    path: string,
    init: { method: "GET" | "POST" | "DELETE"; body?: unknown } = { method: "GET" },
  ): Promise<unknown> {
    const res = await fetch(`${base}${path}`, {
      method: init.method,
      headers: {
        authorization: `Bearer ${conn.token}`,
        accept: "application/json",
        ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    const text = await res.text();
    if (!res.ok) throw new OpenWebUiApiError(res.status, text, path);
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      throw new OpenWebUiApiError(res.status, `non-JSON response: ${text}`, path);
    }
  }

  function asModelArray(value: unknown): OpenWebUiModel[] {
    if (Array.isArray(value)) return value as OpenWebUiModel[];
    // Some builds wrap the list under `{ data: [...] }`.
    if (value && typeof value === "object" && Array.isArray((value as { data?: unknown }).data)) {
      return (value as { data: OpenWebUiModel[] }).data;
    }
    return [];
  }

  /** `call`, but a 404 resolves to null instead of throwing (for existence probes). */
  async function callMaybe(path: string): Promise<unknown> {
    try {
      return await call(path);
    } catch (err) {
      if (err instanceof OpenWebUiApiError && err.status === 404) return null;
      throw err;
    }
  }

  function asToolServerArray(value: unknown): OpenWebUiToolServer[] {
    const list = (value as { TOOL_SERVER_CONNECTIONS?: unknown })?.TOOL_SERVER_CONNECTIONS;
    return Array.isArray(list) ? (list as OpenWebUiToolServer[]) : [];
  }

  function asToolArray(value: unknown): OpenWebUiTool[] {
    if (Array.isArray(value)) return value as OpenWebUiTool[];
    if (value && typeof value === "object" && Array.isArray((value as { data?: unknown }).data)) {
      return (value as { data: OpenWebUiTool[] }).data;
    }
    return [];
  }

  return {
    async listModels() {
      return asModelArray(await call("/api/v1/models/"));
    },
    async listBaseModels() {
      return asModelArray(await call("/api/v1/models/base"));
    },
    async getModel(id) {
      return (await call(`/api/v1/models/model?id=${encodeURIComponent(id)}`)) as OpenWebUiModel;
    },
    async createModel(body) {
      return (await call("/api/v1/models/create", { method: "POST", body })) as OpenWebUiModel;
    },
    async updateModel(id, patch) {
      const current = (await call(
        `/api/v1/models/model?id=${encodeURIComponent(id)}`,
      )) as OpenWebUiModel;
      const merged = deepMerge(current, patch as Record<string, unknown>);
      return (await call(`/api/v1/models/model/update?id=${encodeURIComponent(id)}`, {
        method: "POST",
        body: merged,
      })) as OpenWebUiModel;
    },
    async deleteModel(id) {
      return call(`/api/v1/models/model/delete?id=${encodeURIComponent(id)}`, { method: "POST" });
    },
    async toggleModel(id) {
      return (await call(`/api/v1/models/model/toggle?id=${encodeURIComponent(id)}`, {
        method: "POST",
      })) as OpenWebUiModel;
    },

    async getToolServers() {
      return asToolServerArray(await call("/api/v1/configs/tool_servers"));
    },
    async setToolServers(servers) {
      return asToolServerArray(
        await call("/api/v1/configs/tool_servers", {
          method: "POST",
          body: { TOOL_SERVER_CONNECTIONS: servers },
        }),
      );
    },

    async listTools() {
      return asToolArray(await call("/api/v1/tools/"));
    },
    async getTool(id) {
      return (await callMaybe(
        `/api/v1/tools/id/${encodeURIComponent(id)}`,
      )) as OpenWebUiTool | null;
    },
    async createTool(body) {
      return (await call("/api/v1/tools/create", { method: "POST", body })) as OpenWebUiTool;
    },
    async updateTool(id, body) {
      return (await call(`/api/v1/tools/id/${encodeURIComponent(id)}/update`, {
        method: "POST",
        body,
      })) as OpenWebUiTool;
    },
    async setToolValves(id, valves) {
      return call(`/api/v1/tools/id/${encodeURIComponent(id)}/valves/update`, {
        method: "POST",
        body: valves,
      });
    },
    async deleteTool(id) {
      try {
        await call(`/api/v1/tools/id/${encodeURIComponent(id)}/delete`, { method: "DELETE" });
      } catch (err) {
        if (err instanceof OpenWebUiApiError && err.status === 404) return;
        throw err;
      }
    },

    async exportConfig() {
      return (await call("/api/v1/configs/export")) as Record<string, unknown>;
    },
    async importConfig(config) {
      return call("/api/v1/configs/import", { method: "POST", body: { config } });
    },
  };
}

/**
 * Recursively merge `patch` onto `base` for plain objects; scalars and arrays
 * in `patch` replace. `undefined` patch values are skipped so callers can build
 * a sparse patch without clobbering existing fields.
 */
function deepMerge(
  base: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    const prev = out[k];
    if (isPlainObject(prev) && isPlainObject(v)) {
      out[k] = deepMerge(prev, v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
