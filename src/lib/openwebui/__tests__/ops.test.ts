import { describe, expect, it, vi } from "vitest";
import type { OpenWebUiClient } from "@/lib/openwebui/client";
import { OPENWEBUI_MODEL_OPS_BY_NAME } from "@/lib/openwebui/ops";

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
    listTools: vi.fn(async () => []),
    getTool: vi.fn(async () => null),
    createTool: vi.fn(async (b) => ({ id: b.id })),
    updateTool: vi.fn(async (id) => ({ id })),
    setToolValves: vi.fn(async () => ({})),
    deleteTool: vi.fn(async () => {}),
    exportConfig: vi.fn(async () => ({})),
    importConfig: vi.fn(async () => ({})),
  };
}

function op(name: string) {
  const o = OPENWEBUI_MODEL_OPS_BY_NAME.get(name);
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
