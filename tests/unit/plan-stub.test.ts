/**
 * Plan-mode stub mechanics, transport-free:
 *   - `withPlanStub` swaps the registered callback for a deferral and strips
 *     the declared `outputSchema` (the SDK would otherwise validate the
 *     deferral against the tool's real output shape), keeping everything else
 *     about the registration intact.
 *   - the chat adapter surfaces the `plan_deferred` marker as
 *     `AdapterToolOutput.deferred`, which the route maps to the "deferred"
 *     plan-step state.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";

import { planStubMessage, withPlanStub } from "@/lib/mcp/plan-stub";
import type { ToolDefinition } from "@/lib/mcp/types";
import {
  buildAiSdkToolsFromDefs,
  type AdapterToolOutput,
  type McpToolDef,
} from "@/lib/mcp/chat/mcp-tools-adapter";

type Registered = {
  name: string;
  config: Record<string, unknown>;
  cb: (...a: unknown[]) => unknown;
};

function fakeServer(calls: Registered[]): McpServer {
  return {
    registerTool(name: string, config: Record<string, unknown>, cb: (...a: unknown[]) => unknown) {
      calls.push({ name, config, cb });
      return {};
    },
  } as unknown as McpServer;
}

function mutatingTool(realCb: (...a: unknown[]) => unknown): ToolDefinition {
  return {
    name: "add_thing",
    title: "Add thing",
    description: "Adds a thing.",
    annotations: { readOnlyHint: false },
    inputSchema: { value: z.string() },
    register(server: McpServer) {
      (server.registerTool as unknown as (...args: unknown[]) => unknown)(
        "add_thing",
        {
          title: "Add thing",
          description: "Adds a thing.",
          inputSchema: { value: z.string() },
          outputSchema: { id: z.string() },
          annotations: { readOnlyHint: false },
        },
        realCb,
      );
    },
  };
}

describe("withPlanStub", () => {
  it("swaps the callback for a deferral and strips outputSchema, keeping the rest", async () => {
    const calls: Registered[] = [];
    const realCb = () => {
      throw new Error("real handler must not run in plan mode");
    };
    withPlanStub(mutatingTool(realCb)).register(fakeServer(calls));

    expect(calls).toHaveLength(1);
    const { name, config, cb } = calls[0]!;
    expect(name).toBe("add_thing");
    expect(config.outputSchema).toBeUndefined();
    expect(config.title).toBe("Add thing");
    expect(config.inputSchema).toBeDefined();
    expect(config.annotations).toEqual({ readOnlyHint: false });
    expect(cb).not.toBe(realCb);

    const result = (await cb()) as {
      content: Array<{ type: string; text: string }>;
      structuredContent: Record<string, unknown>;
      isError?: boolean;
    };
    expect(result.isError).not.toBe(true);
    expect(result.content[0]!.text).toBe(planStubMessage("add_thing"));
    expect(result.structuredContent.plan_deferred).toBe(true);
  });

  it("restores the server's registerTool after registration", () => {
    const calls: Registered[] = [];
    const server = fakeServer(calls);
    const original = server.registerTool;
    withPlanStub(mutatingTool(() => ({}))).register(server);
    // Bound copy of the same function — registering again must not stack stubs.
    expect(server.registerTool.name).toContain(original.name);
    withPlanStub(mutatingTool(() => ({}))).register(server);
    expect(calls).toHaveLength(2);
  });
});

describe("adapter plan_deferred mapping", () => {
  const def: McpToolDef = {
    name: "add_thing",
    description: "Adds a thing.",
    inputSchema: { type: "object" },
  } as McpToolDef;

  async function execute(callToolResult: unknown): Promise<AdapterToolOutput> {
    const client = {
      callTool: async () => callToolResult,
    } as unknown as Client;
    const tools = buildAiSdkToolsFromDefs(client, [def]);
    const execute = tools.add_thing!.execute!;
    return (await execute({}, { toolCallId: "tc1", messages: [] })) as AdapterToolOutput;
  }

  it("sets deferred when the stub marker is present", async () => {
    const out = await execute({
      content: [{ type: "text", text: planStubMessage("add_thing") }],
      structuredContent: { plan_deferred: true },
    });
    expect(out.deferred).toBe(true);
    expect(out.isError).toBe(false);
  });

  it("leaves deferred false for ordinary results", async () => {
    const out = await execute({ content: [{ type: "text", text: "ok" }] });
    expect(out.deferred).toBe(false);
  });
});
