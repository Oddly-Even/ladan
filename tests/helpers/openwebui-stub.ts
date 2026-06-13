/**
 * Stateful in-memory OpenWebUI fetch stub covering the full pairing surface:
 * tool-server config, the bridge tool (create/get/update/delete), valve writes,
 * the config export/import, plus the prompts, models, and banners admin routes
 * pairing can provision. State persists across calls so re-pair / unpair / expose
 * are observable; mutations are recorded for assertions. Shared by the pairing
 * and expose-collection integration tests.
 */
import { vi } from "vitest";

export type ToolServerEntry = {
  url: string;
  path?: string;
  auth_type?: string | null;
  key?: string | null;
  [k: string]: unknown;
};

type ToolForm = { id: string; name: string; content: string; meta: unknown };
type PromptForm = { id?: string; command: string; content: string; [k: string]: unknown };
type BannerForm = { id: string; content: string; [k: string]: unknown };
type ModelForm = { id: string; [k: string]: unknown };

export function stubOpenWebUi(seed: ToolServerEntry[] = [], unreachable: string[] = []) {
  let connections: ToolServerEntry[] = [...seed];
  const tools = new Map<string, ToolForm>();
  const valveWrites: { id: string; valves: Record<string, unknown> }[] = [];
  const toolCreates: ToolForm[] = [];
  const toolUpdates: string[] = [];
  const toolDeletes: string[] = [];
  let lastImportedConfig: Record<string, unknown> | null = null;

  const prompts = new Map<string, PromptForm>();
  let promptSeq = 0;
  const models = new Map<string, ModelForm>();
  let banners: BannerForm[] = [];

  const fn = vi.fn(async (rawUrl: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(init.body as string) : undefined;
    const json = (b: unknown, status = 200) =>
      ({ ok: status < 300, status, text: async () => JSON.stringify(b) }) as Response;
    const path = new URL(rawUrl).pathname;
    const url = rawUrl;

    if (path === "/api/v1/configs/tool_servers/verify" && method === "POST") {
      const u = (body as { url?: string }).url ?? "";
      return unreachable.includes(u)
        ? json({ detail: "unreachable" }, 400)
        : json({ status: true });
    }
    if (url.endsWith("/api/v1/configs/tool_servers")) {
      if (method === "POST") {
        connections = (body as { TOOL_SERVER_CONNECTIONS: ToolServerEntry[] })
          .TOOL_SERVER_CONNECTIONS;
        return json({ TOOL_SERVER_CONNECTIONS: connections });
      }
      return json({ TOOL_SERVER_CONNECTIONS: connections });
    }
    if (url.endsWith("/api/v1/configs/export")) return json({ EXISTING: "keep-me" });
    if (url.endsWith("/api/v1/configs/import")) {
      lastImportedConfig = (body as { config: Record<string, unknown> }).config;
      return json({ ok: true });
    }
    if (path === "/api/v1/configs/banners") {
      if (method === "POST") {
        banners = (body as { banners: BannerForm[] }).banners;
        return json(banners);
      }
      return json(banners);
    }

    // Prompts.
    if (path === "/api/v1/prompts/" && method === "GET") return json([...prompts.values()]);
    if (path === "/api/v1/prompts/create" && method === "POST") {
      const id = `p${++promptSeq}`;
      const p: PromptForm = { id, ...(body as PromptForm) };
      prompts.set(id, p);
      return json(p);
    }
    const promptIdMatch = path.match(/^\/api\/v1\/prompts\/id\/([^/]+)\/(update|delete)$/);
    if (promptIdMatch) {
      const id = decodeURIComponent(promptIdMatch[1]!);
      if (promptIdMatch[2] === "update" && method === "POST") {
        prompts.set(id, { id, ...(body as PromptForm) });
        return json(prompts.get(id));
      }
      if (promptIdMatch[2] === "delete" && method === "DELETE") {
        prompts.delete(id);
        return json(true);
      }
    }

    // Models (assistant preset). List is /export (flat array) on recent builds.
    if (path === "/api/v1/models/export" && method === "GET") return json([...models.values()]);
    if (path === "/api/v1/models/create" && method === "POST") {
      const m = body as ModelForm;
      models.set(m.id, m);
      return json(m);
    }
    if (path === "/api/v1/models/model" && method === "GET") {
      const id = new URL(rawUrl).searchParams.get("id")!;
      const m = models.get(id);
      return m ? json(m) : json({}, 404);
    }
    if (path === "/api/v1/models/model/update" && method === "POST") {
      const m = body as ModelForm;
      models.set(m.id, m);
      return json(m);
    }
    if (path === "/api/v1/models/model/delete" && method === "POST") {
      const id = (body as { id: string }).id;
      models.delete(id);
      return json(true);
    }

    // Bridge tool endpoints. Match the specific suffixes before the bare get-by-id.
    const idMatch = url.match(
      /\/api\/v1\/tools\/id\/([^/]+)(?:\/(update|delete|valves\/update))?$/,
    );
    if (url.endsWith("/api/v1/tools/create") && method === "POST") {
      const t = body as ToolForm;
      tools.set(t.id, t);
      toolCreates.push(t);
      return json(t);
    }
    if (idMatch) {
      const id = decodeURIComponent(idMatch[1]!);
      const op = idMatch[2];
      if (op === "valves/update") {
        valveWrites.push({ id, valves: body as Record<string, unknown> });
        return json(body);
      }
      if (op === "update") {
        tools.set(id, body as ToolForm);
        toolUpdates.push(id);
        return json(body);
      }
      if (op === "delete" && method === "DELETE") {
        toolDeletes.push(id);
        tools.delete(id);
        return json(true);
      }
      // bare GET /id/{id} — 404 when absent (existence probe).
      const t = tools.get(id);
      return t ? json(t) : json({}, 404);
    }

    return json({}, 404);
  });
  vi.stubGlobal("fetch", fn);
  return {
    current: () => connections,
    valveWrites,
    toolCreates,
    toolUpdates,
    toolDeletes,
    importedConfig: () => lastImportedConfig,
    prompts: () => [...prompts.values()],
    models: () => [...models.values()],
    banners: () => banners,
  };
}
