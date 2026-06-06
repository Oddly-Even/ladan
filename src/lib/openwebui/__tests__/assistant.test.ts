import { describe, expect, it, vi } from "vitest";
import { loadConfig } from "@/lib/config";
import type { OpenWebUiClient } from "@/lib/openwebui/client";
import { provisionAssistant } from "@/lib/openwebui/assistant";
import { LADAN_FILE_BRIDGE_TOOL_ID } from "@/lib/openwebui/bridge-source.generated";

const BASE = loadConfig().PUBLIC_BASE_URL;

function stubClient(overrides: Partial<OpenWebUiClient> = {}): OpenWebUiClient {
  return {
    listModels: vi.fn(async () => []),
    listBaseModels: vi.fn(async () => []),
    getModel: vi.fn(async () => ({ id: "m1" })),
    createModel: vi.fn(async (b) => ({ id: "m1", ...b })),
    updateModel: vi.fn(async () => ({ id: "m1" })),
    deleteModel: vi.fn(async () => ({ ok: true })),
    toggleModel: vi.fn(async () => ({ id: "m1" })),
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
    ...overrides,
  };
}

const input = {
  modelId: "ladan-knowledge-assistant",
  baseModelId: "gpt-oss",
  name: "Assistant",
  systemPrompt: "Be grounded.",
  suggestionPrompts: ["Ask X"],
};

describe("provisionAssistant", () => {
  it("creates a new preset binding the bridge + Ladan tool servers by index", async () => {
    const client = stubClient({
      listModels: vi.fn(async () => []),
      getToolServers: vi.fn(async () => [
        { url: `${BASE}/mcp/a`, path: "openapi.json" },
        { url: "https://foreign.example/x", path: "openapi.json" },
        { url: `${BASE}/mcp/b`, path: "openapi.json" },
      ]),
    });

    const id = await provisionAssistant(client, input);

    expect(id).toBe("ladan-knowledge-assistant");
    expect(client.createModel).toHaveBeenCalledTimes(1);
    expect(client.updateModel).not.toHaveBeenCalled();
    const body = (client.createModel as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(body.id).toBe("ladan-knowledge-assistant");
    expect(body.base_model_id).toBe("gpt-oss");
    expect(body.params).toEqual({ system: "Be grounded." });
    expect(body.meta.suggestion_prompts).toEqual([{ content: "Ask X" }]);
    expect(body.meta.tags).toEqual([{ name: "Ladan" }]);
    // Bridge by stable id; the two Ladan tool servers at indices 0 and 2; foreign skipped.
    expect(body.meta.toolIds).toEqual([LADAN_FILE_BRIDGE_TOOL_ID, "server:0", "server:2"]);
  });

  it("updates an existing preset and unions toolIds without clobbering", async () => {
    const client = stubClient({
      listModels: vi.fn(async () => [
        { id: "ladan-knowledge-assistant", meta: { toolIds: ["custom-tool"] } },
      ]),
      getToolServers: vi.fn(async () => []),
    });

    await provisionAssistant(client, input);

    expect(client.createModel).not.toHaveBeenCalled();
    expect(client.updateModel).toHaveBeenCalledTimes(1);
    const [calledId, patch] = (client.updateModel as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(calledId).toBe("ladan-knowledge-assistant");
    expect(patch.meta.toolIds).toEqual(["custom-tool", LADAN_FILE_BRIDGE_TOOL_ID]);
  });
});
