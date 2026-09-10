/**
 * Minimal, defensive client for Eneo's admin REST API (`/api/v1/...`),
 * authenticated with the operator-pasted service key in the `X-API-Key`
 * header. Mirrors `src/lib/openwebui/client.ts` in spirit: keep request /
 * response shapes loose (Eneo's are versioned and carry many fields we don't
 * touch), name only what pairing uses, and round-trip the rest.
 *
 * Three surfaces are implemented: (1) registration — creating a remote MCP server
 * (with its declared tool catalog), enabling it for the tenant with a bearer
 * credential, syncing + approving its tools on bearer re-provision, listing,
 * and deleting; (2) outward grant→space provisioning — reading /
 * creating spaces + assistants and enabling MCP servers/tools on them; (3) the
 * tenant's personal-assistant governance policy, whose MCP allowlist is how a
 * server reaches every user's personal chat. Eneo
 * speaks native MCP over Streamable HTTP, so (unlike OpenWebUI) there is no
 * OpenAPI tool-server, bridge tool, or valve surface to drive.
 *
 * The base URL + service key come from a decrypted `eneo_connection` row
 * (`src/lib/eneo/connection.ts`), loaded at command time.
 *
 * Source: live Eneo OpenAPI at `/openapi.json` (paths + request/response
 * schemas verified against a running instance).
 */
import {
  asIntegrationUnreachable,
  IntegrationAuthError,
  isAuthStatus,
} from "@/lib/net/integration-fetch";

/** A registered MCP server as Eneo returns it (Eneo's `MCPServerPublic`). Loose. */
export type EneoMcpServer = {
  id: string;
  name?: string;
  http_url?: string;
  http_auth_type?: string;
  has_credentials?: boolean;
  [key: string]: unknown;
};

/**
 * Eneo's credential model for a registered MCP server, rolled up from its
 * two axes (`http_auth_type` × `auth_scope`): `static_bearer` is the classic
 * stored service credential; `per_user` / `per_tenant` are Eneo's "SSO via
 * the organisation's IdP" — its token broker mints an audience-bound token
 * per caller via ID-JAG / RFC 8693 exchange, so no credential is stored.
 */
export type EneoAuthScope = "static_bearer" | "per_user" | "per_tenant";

/** Eneo's `ExchangeProtocol` — how the broker exchanges tokens for SSO servers. */
export type EneoExchangeProtocol = "auto" | "id_jag" | "rfc8693";

/**
 * One declared tool in the create-time catalog. Eneo persists these at
 * registration instead of probing the remote's `tools/list` (which cannot work
 * headlessly for SSO servers — the broker needs a signed-in user). At runtime
 * Eneo exposes the intersection of the declared names and the endpoint's live
 * authenticated `tools/list`, so names must match the wire exactly.
 */
export type EneoToolDeclaration = {
  name: string;
  title?: string;
  description?: string;
  input_schema?: Record<string, unknown>;
};

/** Body for `createMcpServer` — Eneo's `MCPServerCreate`. */
export type EneoMcpServerCreate = {
  name: string;
  http_url: string;
  /** "none" | "bearer". Registration always uses "bearer" (static key or brokered SSO token). */
  http_auth_type: "none" | "bearer";
  description?: string;
  /**
   * The auth credential dict Eneo uses for its create-time connection probe
   * (despite the "schema" name, the service reads it as credentials —
   * `auth_credentials.get("token")`). Pass `{ token }` so the probe authenticates;
   * the persisted tenant credential is set separately via `setMcpServerSettings`.
   * Omit for SSO scopes — the broker mints tokens at call time instead.
   */
  http_auth_config_schema?: Record<string, unknown> | null;
  /** Defaults to `static_bearer` when omitted. */
  auth_scope?: EneoAuthScope;
  /** SSO only: the enterprise IdP issuer the caller's session must come from. */
  expected_idp_issuer?: string | null;
  /** SSO only: the resource identifier the exchanged token is bound to. */
  target_resource_or_scope?: string | null;
  /** SSO only: pin the exchange flow (`auto` lets Eneo pick from discovery). */
  exchange_protocol?: EneoExchangeProtocol;
  /**
   * Declared tool catalog, persisted at create in place of the old post-create
   * sync + approve round-trip. Bounded server-side (max count, per-definition
   * byte ceiling, unique names) — a violating catalog 400s and nothing is
   * persisted. The UPDATE endpoint does not accept it.
   */
  tools?: EneoToolDeclaration[];
};

/** Eneo's `MCPServerCreateResponse` — `{ server, connection }`. */
export type EneoMcpServerCreateResult = {
  server: EneoMcpServer;
  /** Eneo probes the remote on create; this reports that probe (not the approval state). */
  connection?: { success?: boolean; tools_discovered?: number; error_message?: string | null };
};

/**
 * Body for `updateMcpServer` — Eneo's `MCPServerUpdate` (partial). Provisioning
 * pushes the full desired state on every re-provision so the Eneo registration
 * converges (renamed servers, moved URL, refreshed credential). The token must
 * be re-sent because Ladan rotates the grant each provision — Eneo's update
 * re-probes with the supplied credential, falling back to its stale stored one.
 */
export type EneoMcpServerUpdate = {
  name?: string;
  http_url?: string;
  http_auth_type?: "none" | "bearer";
  description?: string;
  http_auth_config_schema?: Record<string, unknown> | null;
  auth_scope?: EneoAuthScope;
  /** Explicit `null` clears the field (Eneo's switched-away-from-SSO semantics). */
  expected_idp_issuer?: string | null;
  target_resource_or_scope?: string | null;
  exchange_protocol?: EneoExchangeProtocol;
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

/** Eneo's `MCPToolSetting` — per-space / per-assistant tool enablement. */
export type EneoMcpToolSetting = { tool_id: string; is_enabled: boolean };

/** One tool of a registered MCP server (Eneo's `MCPServerToolPublic`). Loose. */
export type EneoMcpTool = { id: string; name?: string; [key: string]: unknown };

/**
 * An Eneo space as the spaces API returns it (`SpacePublic`). Loose — we read
 * only the id, name, the enabled MCP servers (for union PATCH), and the
 * assistants (for the provisioning picker); everything else round-trips.
 */
export type EneoSpace = {
  id: string;
  name?: string;
  mcp_servers?: { id: string; name?: string }[];
  default_assistant?: { id: string; name?: string } | null;
  applications?: { assistants?: { items?: { id: string; name?: string }[] } } | null;
  [key: string]: unknown;
};

/**
 * An Eneo assistant (`AssistantPublic`). Loose — we read id, name, the MCP wiring,
 * the current system prompt (`prompt.text`) so we can refresh only Ladan's fenced
 * section without clobbering the operator's prompt, and the assistant's OWN
 * knowledge (so the steering prompt can defer to it — see `steering-host.ts`).
 *
 * The knowledge fields are optional: an Eneo predating on-demand knowledge
 * retrieval omits `knowledge_mode`, and we degrade to "the host retrieves its own
 * knowledge by injection" rather than failing.
 */
export type EneoAssistant = {
  id: string;
  name?: string;
  mcp_servers?: { id: string; name?: string }[];
  mcp_tools?: EneoMcpToolSetting[];
  /** The assistant's current system prompt (`PromptPublic`); we read `.text`. */
  prompt?: { text?: string; [key: string]: unknown } | null;
  /** Eneo collections attached to the assistant (`AssistantPublic.groups`). */
  groups?: { id?: string; name?: string }[];
  /** Crawled websites attached to the assistant. */
  websites?: { id?: string; name?: string | null; url?: string }[];
  /** Integration-sourced knowledge (SharePoint, Confluence, …) attached to it. */
  integration_knowledge_list?: { id?: string; name?: string }[];
  /** `tool` = on-demand knowledge tools; `inject` = passages packed per turn. */
  knowledge_mode?: "tool" | "inject";
  [key: string]: unknown;
};

/** Body for `updateSpace` — the MCP-wiring subset of Eneo's partial space update. */
export type EneoMcpWiringUpdate = {
  mcp_servers?: { id: string }[];
  mcp_tools?: EneoMcpToolSetting[];
};

/**
 * Eneo's `PromptCreate` — the assistant's system prompt. `text` is required and
 * REPLACES the whole prompt (each update mints a new prompt version), so callers
 * must read the current `prompt.text`, splice their section in, and send it back.
 */
export type EneoPromptCreate = { text: string; description?: string };

/**
 * Body for `updateAssistant` — the MCP wiring plus the optional system prompt
 * (Eneo's partial `AssistantUpdate`). The `prompt` field is ignored on CREATE
 * (Eneo deprecated it there) but honoured on this update endpoint.
 */
export type EneoAssistantUpdate = EneoMcpWiringUpdate & { prompt?: EneoPromptCreate };

/** One allowlisted server in Eneo's personal-assistant governance policy. */
export type EneoPolicyMcpServer = { mcp_server_id: string; is_default_enabled: boolean };

/** A capability row (web search, image generation) in the same policy. Round-tripped verbatim. */
export type EneoPolicyCapability = { purpose: string; is_default_enabled?: boolean };

/**
 * The `mcp_restriction` dimension of Eneo's tenant-wide governance policy for
 * the personal assistant (`GovernancePolicyPublic.mcp_restriction`). A PUT
 * replaces the WHOLE dimension, and `capabilities` resets to empty when
 * omitted, so callers read, splice their own server in, and echo the rest.
 * Eneo clears `servers` whenever `enabled` is false — the allowlist cannot be
 * pre-seeded while the tenant's switch is off.
 */
export type EneoMcpRestriction = {
  enabled: boolean;
  servers: EneoPolicyMcpServer[];
  disabled_tool_ids: string[];
  capabilities: EneoPolicyCapability[];
};

/** Eneo's `GovernancePolicyPublic`. Loose — we read and write `mcp_restriction` only. */
export type EneoGovernancePolicy = {
  mcp_restriction: EneoMcpRestriction;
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
  /** GET `/mcp-servers/{id}/tools/` — the server's tools (after sync + approve). */
  getMcpServerTools(id: string): Promise<EneoMcpTool[]>;

  // --- Spaces + assistants (outward grant→space provisioning) ---

  /** GET `/spaces/` — the spaces the connection's key can see (provisioning picker). */
  listSpaces(): Promise<EneoSpace[]>;
  /** GET `/spaces/{id}/` — full space (carries `mcp_servers` + assistants). */
  getSpace(id: string): Promise<EneoSpace>;
  /** POST `/spaces/` — create a shared space. Needs a user-owned Eneo key. */
  createSpace(name: string): Promise<EneoSpace>;
  /** PATCH `/spaces/{id}/` — enable MCP servers/tools on the space (partial, arrays replace). */
  updateSpace(id: string, body: EneoMcpWiringUpdate): Promise<EneoSpace>;
  /** POST `/spaces/{id}/applications/assistants/` — create an assistant. Needs a user-owned key. */
  createAssistant(spaceId: string, name: string): Promise<EneoAssistant>;
  /** GET `/assistants/{id}/` — full assistant (carries `mcp_servers` + `mcp_tools`). */
  getAssistant(id: string): Promise<EneoAssistant>;
  /**
   * POST `/assistants/{id}/` — update (partial). We send the MCP-wiring subset
   * (arrays replace) and, when provisioning, the system `prompt` (replaces).
   */
  updateAssistant(id: string, body: EneoAssistantUpdate): Promise<EneoAssistant>;

  // --- Personal-assistant governance (personal-chat provisioning) ---

  /**
   * GET `/admin/governance-policy/` — the tenant's personal-assistant policy.
   * A 404 means the Eneo predates the policy (PR #417) and surfaces as
   * `EneoApiError`; callers map it to "unsupported".
   */
  getGovernancePolicy(): Promise<EneoGovernancePolicy>;
  /** PUT `/admin/governance-policy/` — replace the `mcp_restriction` dimension only. */
  updateGovernancePolicy(body: {
    mcp_restriction: EneoMcpRestriction;
  }): Promise<EneoGovernancePolicy>;
};

export function createEneoClient(conn: { baseUrl: string; apiKey: string }): EneoClient {
  const base = conn.baseUrl.replace(/\/+$/, "");

  async function call(
    path: string,
    init: { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; body?: unknown } = {
      method: "GET",
    },
  ): Promise<unknown> {
    let res: Response;
    try {
      res = await fetch(`${base}/api/v1${path}`, {
        method: init.method,
        headers: {
          "x-api-key": conn.apiKey,
          accept: "application/json",
          ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
        },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      });
    } catch (err) {
      // A bare "fetch failed" (ECONNREFUSED, DNS, …) means the connection URL is
      // unreachable — surface which integration and why, not the opaque message.
      const unreachable = asIntegrationUnreachable("Eneo", base, err);
      if (unreachable) throw unreachable;
      throw err;
    }
    const text = await res.text();
    if (!res.ok) {
      const apiError = new EneoApiError(res.status, text, path);
      // A refused credential is not a generic API fault: it has its own
      // remediation ("re-paste the admin key"), so it gets its own vendor-neutral
      // error type. The `EneoApiError` rides along as `cause` for logs.
      if (isAuthStatus(res.status)) {
        throw new IntegrationAuthError("Eneo", base, res.status, { cause: apiError });
      }
      throw apiError;
    }
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      throw new EneoApiError(res.status, `non-JSON response: ${text}`, path);
    }
  }

  /** Eneo list endpoints variously return a bare array, `{items}`, or `{data}`. */
  function asArray<T>(value: unknown): T[] {
    if (Array.isArray(value)) return value as T[];
    const obj = value as { items?: unknown; data?: unknown } | null;
    if (obj && Array.isArray(obj.items)) return obj.items as T[];
    if (obj && Array.isArray(obj.data)) return obj.data as T[];
    return [];
  }
  const asServerArray = (v: unknown): EneoMcpServer[] => asArray<EneoMcpServer>(v);
  const asSpaceArray = (v: unknown): EneoSpace[] => asArray<EneoSpace>(v);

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
    async getMcpServerTools(id) {
      const res = await call(`/mcp-servers/${encodeURIComponent(id)}/tools/`);
      // `MCPServerToolList` is `{ items, count }`; tolerate a bare array too.
      const items = Array.isArray(res) ? res : ((res as { items?: unknown } | null)?.items ?? []);
      return (Array.isArray(items) ? items : []) as EneoMcpTool[];
    },

    async listSpaces() {
      return asSpaceArray(await call("/spaces/"));
    },
    async getSpace(id) {
      return (await call(`/spaces/${encodeURIComponent(id)}/`)) as EneoSpace;
    },
    async createSpace(name) {
      return (await call("/spaces/", { method: "POST", body: { name } })) as EneoSpace;
    },
    async updateSpace(id, body) {
      return (await call(`/spaces/${encodeURIComponent(id)}/`, {
        method: "PATCH",
        body,
      })) as EneoSpace;
    },
    async createAssistant(spaceId, name) {
      return (await call(`/spaces/${encodeURIComponent(spaceId)}/applications/assistants/`, {
        method: "POST",
        body: { name },
      })) as EneoAssistant;
    },
    async getAssistant(id) {
      return (await call(`/assistants/${encodeURIComponent(id)}/`)) as EneoAssistant;
    },
    async updateAssistant(id, body) {
      return (await call(`/assistants/${encodeURIComponent(id)}/`, {
        method: "POST",
        body,
      })) as EneoAssistant;
    },

    async getGovernancePolicy() {
      return normalizePolicy(await call("/admin/governance-policy/"));
    },
    async updateGovernancePolicy(body) {
      return normalizePolicy(await call("/admin/governance-policy/", { method: "PUT", body }));
    },
  };
}

/** Fill the list fields so callers can echo the dimension back without null checks. */
function normalizePolicy(value: unknown): EneoGovernancePolicy {
  const policy = (value ?? {}) as Partial<EneoGovernancePolicy>;
  const restriction = (policy.mcp_restriction ?? {}) as Partial<EneoMcpRestriction>;
  return {
    ...policy,
    mcp_restriction: {
      enabled: restriction.enabled === true,
      servers: Array.isArray(restriction.servers) ? restriction.servers : [],
      disabled_tool_ids: Array.isArray(restriction.disabled_tool_ids)
        ? restriction.disabled_tool_ids
        : [],
      capabilities: Array.isArray(restriction.capabilities) ? restriction.capabilities : [],
    },
  };
}
