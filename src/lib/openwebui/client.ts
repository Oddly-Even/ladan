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
};

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends Record<string, unknown> ? DeepPartial<T[K]> : T[K];
};

export function createOpenWebUiClient(conn: { baseUrl: string; token: string }): OpenWebUiClient {
  const base = conn.baseUrl.replace(/\/+$/, "");

  async function call(
    path: string,
    init: { method: "GET" | "POST"; body?: unknown } = { method: "GET" },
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
