import { describe, expect, it, vi } from "vitest";
import type { OpenWebUiClient } from "@/lib/openwebui/client";
import { resolveOrgContext } from "@/lib/openwebui/defaults";
import { loadRecipeOverrides } from "@/lib/recipes/store";
import { allApiKeyServerToolKinds } from "@/lib/mcp/effective-tools";
import { OPENWEBUI_OPS_BY_NAME } from "@/lib/openwebui/ops";

// The recipe resolvers + tool-kind gate hit the DB; stub them so the
// prompt-provisioning ops are exercised against a known recipe set + tool set.
vi.mock("@/lib/openwebui/defaults", async (orig) => ({
  ...(await orig<typeof import("@/lib/openwebui/defaults")>()),
  resolveOrgContext: vi.fn(),
}));
vi.mock("@/lib/recipes/store", () => ({ loadRecipeOverrides: vi.fn() }));
vi.mock("@/lib/mcp/effective-tools", () => ({ allApiKeyServerToolKinds: vi.fn() }));

function stubClient(): OpenWebUiClient {
  return {
    listModels: vi.fn(async () => []),
    listBaseModels: vi.fn(async () => []),
    getModel: vi.fn(async () => ({ id: "m1" })),
    createModel: vi.fn(async (b) => ({ id: "m1", ...b })),
    updateModel: vi.fn(async () => ({ id: "m1" })),
    deleteModel: vi.fn(async () => ({ ok: true })),
    toggleModel: vi.fn(async () => ({ id: "m1" })),
    // Pairing surface — unused by the model ops under test, stubbed for the type.
    getToolServers: vi.fn(async () => []),
    setToolServers: vi.fn(async () => []),
    verifyToolServer: vi.fn(async () => true),
    listTools: vi.fn(async () => []),
    getTool: vi.fn(async () => null),
    createTool: vi.fn(async (b) => ({ id: b.id })),
    updateTool: vi.fn(async (id) => ({ id })),
    setToolValves: vi.fn(async () => ({})),
    deleteTool: vi.fn(async () => {}),
    exportConfig: vi.fn(async () => ({})),
    importConfig: vi.fn(async () => ({})),
    listPrompts: vi.fn(async () => []),
    getPrompt: vi.fn(async () => null),
    createPrompt: vi.fn(async (b) => ({ command: b.command, content: b.content })),
    updatePrompt: vi.fn(async (_id, b) => ({ command: b.command, content: b.content })),
    deletePrompt: vi.fn(async () => {}),
    getBanners: vi.fn(async () => []),
    setBanners: vi.fn(async (b) => b),
  };
}

function op(name: string) {
  const o = OPENWEBUI_OPS_BY_NAME.get(name);
  if (!o) throw new Error(`missing op ${name}`);
  return o;
}

describe("OpenWebUI ops", () => {
  it("read ops are non-confirming and read-only", () => {
    for (const name of ["list_models", "list_base_models", "get_model"]) {
      expect(op(name).readOnly).toBe(true);
      expect(op(name).requiresConfirm ?? false).toBe(false);
    }
  });

  it("mutating ops require confirmation; only delete is destructive", () => {
    for (const name of ["update_model", "create_model", "toggle_model", "delete_model"]) {
      expect(op(name).readOnly).toBe(false);
      expect(op(name).requiresConfirm).toBe(true);
    }
    expect(op("delete_model").destructiveHint).toBe(true);
    expect(op("update_model").destructiveHint ?? false).toBe(false);
  });

  it("update_model maps friendly fields into the OpenWebUI patch shape", async () => {
    const client = stubClient();
    const o = op("update_model");
    const args = o.parse({
      model_id: "m1",
      system_prompt: "Be terse",
      temperature: 0.5,
      num_ctx: 8192,
      name: "Terse GPT",
      description: "A terse assistant",
    });
    await o.run(client, args);

    expect(client.updateModel).toHaveBeenCalledWith("m1", {
      name: "Terse GPT",
      params: { system: "Be terse", temperature: 0.5, num_ctx: 8192 },
      meta: { description: "A terse assistant" },
    });
  });

  it("update_model omits unset fields from the patch", async () => {
    const client = stubClient();
    const o = op("update_model");
    await o.run(client, o.parse({ model_id: "m1", system_prompt: "Hi" }));
    expect(client.updateModel).toHaveBeenCalledWith("m1", { params: { system: "Hi" } });
  });

  it("get_model rejects missing model_id", () => {
    expect(() => op("get_model").parse({})).toThrow();
  });

  it("create_model forwards the id plus the preset patch", async () => {
    const client = stubClient();
    const o = op("create_model");
    await o.run(
      client,
      o.parse({ id: "new1", name: "New", base_model_id: "base", system_prompt: "S" }),
    );
    expect(client.createModel).toHaveBeenCalledWith({
      id: "new1",
      name: "New",
      base_model_id: "base",
      params: { system: "S" },
    });
  });
});

describe("OpenWebUI prompt ops", () => {
  it("list_prompts is read-only; mutating prompt ops confirm; delete/remove are destructive", () => {
    expect(op("list_prompts").readOnly).toBe(true);
    for (const name of [
      "create_prompt",
      "update_prompt",
      "delete_prompt",
      "provision_knowledge_prompts",
      "remove_knowledge_prompts",
    ]) {
      expect(op(name).readOnly).toBe(false);
      expect(op(name).requiresConfirm).toBe(true);
    }
    expect(op("delete_prompt").destructiveHint).toBe(true);
    expect(op("remove_knowledge_prompts").destructiveHint).toBe(true);
    expect(op("create_prompt").destructiveHint ?? false).toBe(false);
  });

  it("create_prompt normalizes the command to a single leading slash", async () => {
    const client = stubClient();
    const o = op("create_prompt");
    await o.run(client, o.parse({ command: "overview", title: "Overview", content: "Body" }));
    expect(client.createPrompt).toHaveBeenCalledWith({
      command: "/overview",
      title: "Overview",
      content: "Body",
    });
  });

  it("update_prompt resolves the id by command and keeps unchanged fields", async () => {
    const client = stubClient();
    (client.listPrompts as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
      { id: "uuid-1", command: "/overview", name: "Old title", content: "Old body" },
    ]);
    (client.getPrompt as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      id: "uuid-1",
      command: "/overview",
      name: "Old title",
      content: "Old body",
    });
    const o = op("update_prompt");
    await o.run(client, o.parse({ command: "/overview", content: "New body" }));
    expect(client.updatePrompt).toHaveBeenCalledWith("uuid-1", {
      command: "/overview",
      title: "Old title",
      content: "New body",
    });
  });

  it("update_prompt throws when no prompt has the command", async () => {
    const client = stubClient();
    const o = op("update_prompt");
    await expect(o.run(client, o.parse({ command: "/missing", content: "x" }))).rejects.toThrow();
  });

  it("provision_knowledge_prompts installs the tool-gated recipe set, updating existing by command", async () => {
    vi.mocked(resolveOrgContext).mockResolvedValueOnce({ organizationName: "Org", language: "en" });
    vi.mocked(loadRecipeOverrides).mockResolvedValueOnce(null);
    // Only overview + search_knowledge are exposed → overview/research/answer/factcheck.
    vi.mocked(allApiKeyServerToolKinds).mockResolvedValueOnce(
      new Set(["overview", "search_knowledge"]),
    );
    const client = stubClient();
    // One recipe command already exists (by command), the rest are new.
    (client.listPrompts as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
      { id: "uuid-overview", command: "/overview", content: "stale" },
    ]);
    const o = op("provision_knowledge_prompts");
    const result = (await o.run(client, o.parse({}))) as { installed: string[] };

    expect(result.installed).toEqual(["/overview", "/research", "/answer", "/factcheck"]);
    // The pre-existing one is updated in place by its resolved id…
    expect(client.updatePrompt).toHaveBeenCalledWith(
      "uuid-overview",
      expect.objectContaining({ command: "/overview" }),
    );
    // …and a missing one is created.
    expect(client.createPrompt).toHaveBeenCalledWith(
      expect.objectContaining({ command: "/research" }),
    );
    // A recipe whose tools aren't exposed is NOT installed.
    expect(result.installed).not.toContain("/eservices");
  });

  it("remove_knowledge_prompts deletes the recipe commands found in the list (ungated)", async () => {
    vi.mocked(resolveOrgContext).mockResolvedValueOnce({ organizationName: "Org", language: "en" });
    vi.mocked(loadRecipeOverrides).mockResolvedValueOnce(null);
    const client = stubClient();
    (client.listPrompts as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
      { id: "uuid-overview", command: "/overview", content: "x" },
      { id: "uuid-foreign", command: "/not-ladan", content: "y" },
    ]);
    const o = op("remove_knowledge_prompts");
    await o.run(client, o.parse({}));
    expect(client.deletePrompt).toHaveBeenCalledWith("uuid-overview");
    expect(client.deletePrompt).not.toHaveBeenCalledWith("uuid-foreign");
  });
});

describe("OpenWebUI assistant ops", () => {
  it("assistant ops require confirmation and are non-destructive", () => {
    for (const name of ["set_suggestion_prompts", "provision_knowledge_assistant"]) {
      expect(op(name).readOnly).toBe(false);
      expect(op(name).requiresConfirm).toBe(true);
      expect(op(name).destructiveHint ?? false).toBe(false);
    }
  });

  it("set_suggestion_prompts maps the strings into OpenWebUI's chip shape", async () => {
    const client = stubClient();
    const o = op("set_suggestion_prompts");
    await o.run(client, o.parse({ model_id: "m1", prompts: ["Ask about X", "Ask about Y"] }));
    expect(client.updateModel).toHaveBeenCalledWith("m1", {
      meta: { suggestion_prompts: [{ content: "Ask about X" }, { content: "Ask about Y" }] },
    });
  });
});
