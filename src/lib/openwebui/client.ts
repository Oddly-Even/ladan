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
import {
  asIntegrationUnreachable,
  IntegrationAuthError,
  isAuthStatus,
} from "@/lib/net/integration-fetch";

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
 * An OpenWebUI user group (`/api/v1/groups/`) — the de-facto sharing primitive.
 * A model preset's `access_control.read.group_ids` references these. Loose for the
 * same reason as the model shape; only the fields the provision picker needs are named.
 */
export type OpenWebUiGroup = {
  id: string;
  name?: string;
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

/**
 * An OpenWebUI prompt — a reusable slash-command snippet (`/command`) users
 * invoke in chat. Loose by design: the create body is `PromptForm` and shapes
 * shift across versions, so we name only the fields pairing/ops touch and
 * round-trip the rest. The `id` is a server-assigned UUID (the unique key is
 * `command`); pairing/ops resolve `command` → `id` from `listPrompts()` because
 * the write/delete routes are id-keyed. Recent OpenWebUI uses `name` for the
 * title; older builds used `title` — we send both, since extra fields are
 * ignored by the receiving model.
 */
export type OpenWebUiPrompt = {
  id?: string;
  command: string;
  name?: string;
  title?: string;
  content: string;
  access_control?: unknown;
  [key: string]: unknown;
};

/** Body for `createPrompt` / `updatePrompt` — OpenWebUI's `PromptForm`. */
export type OpenWebUiPromptCreate = {
  command: string;
  /** Sent as both `name` (current) and `title` (legacy) by the client. */
  title: string;
  content: string;
};

/**
 * An admin banner (OpenWebUI's `BannerModel`). Loose like the others; Ladan
 * round-trips foreign banners untouched and reconciles its own by stable `id`.
 */
export type OpenWebUiBanner = {
  id: string;
  /** info | warning | error | success */
  type?: string;
  title?: string;
  content: string;
  dismissible?: boolean;
  timestamp?: number;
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
  /**
   * Ask OpenWebUI's backend to fetch this tool server's spec (the same check its
   * admin UI runs). `true` = reachable, `false` = OpenWebUI could not reach/parse
   * it, `null` = the verify endpoint is unavailable (older build) so it can't be
   * determined. Never throws.
   */
  verifyToolServer(server: OpenWebUiToolServer): Promise<boolean | null>;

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

  // --- Prompts: slash-command snippets (prompts/*) ---
  listPrompts(): Promise<OpenWebUiPrompt[]>;
  /** Fetch a prompt by its server id; null on 404. */
  getPrompt(id: string): Promise<OpenWebUiPrompt | null>;
  /** Create a prompt. Sets `access_control: null` (public) so all users see it. */
  createPrompt(body: OpenWebUiPromptCreate): Promise<OpenWebUiPrompt>;
  /** Replace a prompt's title/content by server id; preserves the command. */
  updatePrompt(id: string, body: OpenWebUiPromptCreate): Promise<OpenWebUiPrompt>;
  /** Delete a prompt by server id (no-op-safe: a 404 is swallowed). */
  deletePrompt(id: string): Promise<void>;

  // --- Banners: admin announcement banners (configs/banners) ---
  /** Current admin banner list. */
  getBanners(): Promise<OpenWebUiBanner[]>;
  /** Replace the banner list (full replace); returns the persisted list. */
  setBanners(banners: OpenWebUiBanner[]): Promise<OpenWebUiBanner[]>;

  // --- Groups: user groups (groups/*) — the model-sharing primitive ---
  /** List the instance's user groups (id + name); backs the create-time access picker. */
  listGroups(): Promise<OpenWebUiGroup[]>;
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
    let res: Response;
    try {
      res = await fetch(`${base}${path}`, {
        method: init.method,
        headers: {
          authorization: `Bearer ${conn.token}`,
          accept: "application/json",
          ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
        },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      });
    } catch (err) {
      // A bare "fetch failed" (ECONNREFUSED, DNS, …) means the connection URL is
      // unreachable — surface which integration and why, not the opaque message.
      const unreachable = asIntegrationUnreachable("OpenWebUI", base, err);
      if (unreachable) throw unreachable;
      throw err;
    }
    const text = await res.text();
    if (!res.ok) {
      const apiError = new OpenWebUiApiError(res.status, text, path);
      // See the Eneo client: a refused token is classified apart from other
      // API faults so every surface can offer the right fix.
      if (isAuthStatus(res.status)) {
        throw new IntegrationAuthError("OpenWebUI", base, res.status, { cause: apiError });
      }
      throw apiError;
    }
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      throw new OpenWebUiApiError(res.status, `non-JSON response: ${text}`, path);
    }
  }

  function asModelArray(value: unknown): OpenWebUiModel[] {
    if (Array.isArray(value)) return value as OpenWebUiModel[];
    // Builds wrap the list differently: `/export` is a bare array, `/list` is
    // `{ items, total }`, and some older shapes used `{ data: [...] }`.
    const obj = value as { items?: unknown; data?: unknown } | null;
    if (obj && Array.isArray(obj.items)) return obj.items as OpenWebUiModel[];
    if (obj && Array.isArray(obj.data)) return obj.data as OpenWebUiModel[];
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

  function asPromptArray(value: unknown): OpenWebUiPrompt[] {
    if (Array.isArray(value)) return value as OpenWebUiPrompt[];
    if (value && typeof value === "object" && Array.isArray((value as { data?: unknown }).data)) {
      return (value as { data: OpenWebUiPrompt[] }).data;
    }
    return [];
  }

  function asGroupArray(value: unknown): OpenWebUiGroup[] {
    if (Array.isArray(value)) return value as OpenWebUiGroup[];
    const obj = value as { items?: unknown; data?: unknown } | null;
    if (obj && Array.isArray(obj.items)) return obj.items as OpenWebUiGroup[];
    if (obj && Array.isArray(obj.data)) return obj.data as OpenWebUiGroup[];
    return [];
  }

  function asBannerArray(value: unknown): OpenWebUiBanner[] {
    if (Array.isArray(value)) return value as OpenWebUiBanner[];
    const obj = value as { banners?: unknown; data?: unknown } | null;
    if (obj && Array.isArray(obj.banners)) return obj.banners as OpenWebUiBanner[];
    if (obj && Array.isArray(obj.data)) return obj.data as OpenWebUiBanner[];
    return [];
  }

  /**
   * Build a `PromptForm` body. Sends the title as both `name` (current) and
   * `title` (legacy) — the receiving model ignores whichever it doesn't know —
   * and `access_control: null`, the long-standing marker for a public prompt
   * visible to every user. Pairing/ops pass a normalized command (leading `/`).
   */
  function promptBody(body: OpenWebUiPromptCreate): Record<string, unknown> {
    return {
      command: body.command,
      name: body.title,
      title: body.title,
      content: body.content,
      access_control: null,
    };
  }

  return {
    async listModels() {
      // `/export` is the admin full list of workspace presets (a flat array).
      // The bare `/` route was removed in recent OpenWebUI and now serves the SPA.
      return asModelArray(await call("/api/v1/models/export"));
    },
    async listBaseModels() {
      return asModelArray(await call("/api/v1/models/base"));
    },
    async getModel(id) {
      return (await call(`/api/v1/models/model?id=${encodeURIComponent(id)}`)) as OpenWebUiModel;
    },
    async createModel(body) {
      // OpenWebUI's create handler requires `params` and `meta` to be present in
      // the body (a bare create without them 422s with `params: Field required`).
      // Default both to {} so every caller is safe regardless of which fields it set.
      const full = { ...body, params: body.params ?? {}, meta: body.meta ?? {} };
      return (await call("/api/v1/models/create", {
        method: "POST",
        body: full,
      })) as OpenWebUiModel;
    },
    async updateModel(id, patch) {
      const current = (await call(
        `/api/v1/models/model?id=${encodeURIComponent(id)}`,
      )) as OpenWebUiModel;
      const merged = deepMerge(current, patch as Record<string, unknown>);
      // The update handler reads the id from the body (form_data.id), which the
      // round-tripped `merged` carries; no query param.
      return (await call("/api/v1/models/model/update", {
        method: "POST",
        body: merged,
      })) as OpenWebUiModel;
    },
    async deleteModel(id) {
      // Delete takes the id in the body (ModelIdForm), not a query param.
      return call("/api/v1/models/model/delete", { method: "POST", body: { id } });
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
    async verifyToolServer(server) {
      try {
        await call("/api/v1/configs/tool_servers/verify", { method: "POST", body: server });
        return true;
      } catch (err) {
        if (err instanceof OpenWebUiApiError) {
          // 404/405 → the verify endpoint isn't present on this build; can't tell.
          if (err.status === 404 || err.status === 405) return null;
          // 400 (and similar) → OpenWebUI's backend couldn't reach/parse the spec.
          return false;
        }
        // A non-API error means Ladan couldn't even reach OpenWebUI to ask — that
        // would have failed the earlier pairing steps, so treat as indeterminate.
        return null;
      }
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

    async listPrompts() {
      return asPromptArray(await call("/api/v1/prompts/"));
    },
    async getPrompt(id) {
      return (await callMaybe(
        `/api/v1/prompts/id/${encodeURIComponent(id)}`,
      )) as OpenWebUiPrompt | null;
    },
    async createPrompt(body) {
      return (await call("/api/v1/prompts/create", {
        method: "POST",
        body: promptBody(body),
      })) as OpenWebUiPrompt;
    },
    async updatePrompt(id, body) {
      return (await call(`/api/v1/prompts/id/${encodeURIComponent(id)}/update`, {
        method: "POST",
        body: promptBody(body),
      })) as OpenWebUiPrompt;
    },
    async deletePrompt(id) {
      try {
        await call(`/api/v1/prompts/id/${encodeURIComponent(id)}/delete`, { method: "DELETE" });
      } catch (err) {
        if (err instanceof OpenWebUiApiError && err.status === 404) return;
        throw err;
      }
    },

    async getBanners() {
      return asBannerArray(await call("/api/v1/configs/banners"));
    },
    async setBanners(banners) {
      return asBannerArray(
        await call("/api/v1/configs/banners", { method: "POST", body: { banners } }),
      );
    },

    async listGroups() {
      return asGroupArray(await call("/api/v1/groups/"));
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
