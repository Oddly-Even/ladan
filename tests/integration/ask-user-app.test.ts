/**
 * The always-on `ask_user` tool on the knowledge template.
 *
 *  1. `buildAskUserResult` — the pure handler: a first call returns the
 *     question + options as text fallback + `structuredContent`; the widget's
 *     re-invocation (`selected` set) returns the "User selected: …" text the
 *     model reads.
 *  2. Wire contract via the MCP Inspector: a knowledge server advertises the
 *     always-on `ask_user` with `_meta.ui.resourceUri` and serves the app at
 *     that `ui://` URI.
 *
 * The tool-call path with nested `options` is covered by (1) — the Inspector
 * CLI's `--tool-arg` only takes primitives, so it can't pass the options array.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ElicitRequestSchema, type ElicitRequest } from "@modelcontextprotocol/sdk/types.js";

import { db } from "@/lib/db/client";
import {
  buildAskUserResult,
  askUserElicitParams,
  askUserResultFromElicit,
  ASK_USER_RESOURCE_URI,
  MCP_APP_MIME_TYPE,
} from "@/lib/mcp/tools/ask-user";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { connectChannelMcpClient } from "@/lib/mcp/tools/playground-mcp-client";
import { seedCollectionWithChannel } from "../helpers/seed-collection";
import { closeQueueConnections } from "@/lib/queue/queues";
import { startMcpRouteServer, type McpRouteServer } from "../helpers/mcp-route-server";
import {
  runInspector,
  type ResourceReadResult,
  type ToolsListResult,
} from "../helpers/mcp-inspector";
import "@/mcp-templates";

const OPTIONS = [
  { label: "Parking permit", value: "parking" },
  { label: "Building permit", value: "building" },
];

/** Pull the first text block out of an MCP tool-call result. */
function toolText(result: unknown): string | undefined {
  const content = (result as { content?: unknown }).content;
  const blocks = Array.isArray(content) ? content : [];
  const block = blocks.find(
    (b): b is { type: "text"; text: string } =>
      typeof b === "object" && b !== null && (b as { type?: unknown }).type === "text",
  );
  return block?.text;
}

/**
 * A PUBLIC service channel (credential_mode `none`) over a fresh collection —
 * the runtime generation's anonymous surface, serving `ask_user` always-on at
 * `/mcp/runtime/{channelRef}` with no bearer.
 */
async function knowledgeSurface(slug: string) {
  const cred = await createProviderCredential({
    kind: "openai",
    label: `${slug}-cred`,
    apiKey: `sk-test-${slug}-XXXX`,
  });
  const model = await createEmbeddingModel({
    name: `${slug}-model`,
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: 1536,
  });
  const { channel, grant } = await seedCollectionWithChannel(
    { slug: `${slug}-col`, name: `Collection ${slug}`, embeddingModelId: model.id },
    { credentialMode: "none" },
  );
  return { channelRef: channel.channelRef, grantId: grant.id };
}

describe("buildAskUserResult — pure handler", () => {
  it("returns the question + options as text fallback + structuredContent on the first call", () => {
    const result = buildAskUserResult({
      question: "Which permit did you mean?",
      options: OPTIONS,
      allowOther: true,
    });
    const text = result.content[0]!.text;
    expect(text).toContain("Which permit did you mean?");
    expect(text).toContain("Parking permit");
    expect(text).toContain("[parking]");
    expect(text).toContain("(other"); // allowOther adds the free-text line
    expect(result.structuredContent).toMatchObject({
      question: "Which permit did you mean?",
      allowOther: true,
    });
    expect(result.structuredContent.selected).toBeUndefined();
  });

  it("resolves the option label in the 'User selected' text when selected is set", () => {
    const result = buildAskUserResult({
      question: "Which permit?",
      options: OPTIONS,
      allowOther: true,
      selected: "building",
    });
    expect(result.content[0]!.text).toBe("User selected: Building permit (building)");
    expect(result.structuredContent.selected).toBe("building");
  });

  it("falls back to 'User answered' for a free-text value not in the options", () => {
    const result = buildAskUserResult({
      question: "Which permit?",
      options: OPTIONS,
      allowOther: true,
      selected: "food truck permit",
    });
    expect(result.content[0]!.text).toBe("User answered: food truck permit");
  });

  it("omits the free-text line when allowOther is false", () => {
    const result = buildAskUserResult({
      question: "Which permit?",
      options: OPTIONS,
      allowOther: false,
    });
    expect(result.content[0]!.text).not.toContain("(other");
  });
});

describe("askUserElicitParams — elicitation form schema", () => {
  it("maps options to a titled single-select oneOf and adds 'other' when allowed", () => {
    const params = askUserElicitParams({
      question: "Which permit?",
      options: OPTIONS,
      allowOther: true,
    });
    expect(params.mode).toBe("form");
    // The message is just the question — options render from the schema, not a legend.
    expect(params.message).toBe("Which permit?");
    const choice = params.requestedSchema.properties.choice as { oneOf?: unknown };
    expect(choice.oneOf).toEqual([
      { const: "parking", title: "Parking permit" },
      { const: "building", title: "Building permit" },
    ]);
    expect(params.requestedSchema.properties.other).toBeDefined();
    // With "other" offered, neither field is strictly required.
    expect(params.requestedSchema.required).toBeUndefined();
  });

  it("requires choice and omits 'other' when allowOther is false", () => {
    const params = askUserElicitParams({ question: "Q", options: OPTIONS, allowOther: false });
    expect(params.requestedSchema.properties.other).toBeUndefined();
    expect(params.requestedSchema.required).toEqual(["choice"]);
  });

  it("supports a single option with no escape field (confirm the only valid value)", () => {
    const params = askUserElicitParams({
      question: "Which municipality?",
      options: [{ label: "Upplands Väsby (0114)", value: "0114" }],
      allowOther: false,
    });
    const choice = params.requestedSchema.properties.choice as { oneOf?: unknown };
    expect(choice.oneOf).toEqual([{ const: "0114", title: "Upplands Väsby (0114)" }]);
    expect(params.requestedSchema.properties.other).toBeUndefined();
    expect(params.requestedSchema.required).toEqual(["choice"]);
  });

  it("folds per-option descriptions into the oneOf title, not the message", () => {
    const params = askUserElicitParams({
      question: "Q",
      options: [
        { label: "A", value: "a", description: "the first one" },
        { label: "B", value: "b" },
      ],
      allowOther: false,
    });
    // No duplicated option legend in the message.
    expect(params.message).toBe("Q");
    const choice = params.requestedSchema.properties.choice as { oneOf?: unknown };
    expect(choice.oneOf).toEqual([
      { const: "a", title: "A — the first one" },
      { const: "b", title: "B" },
    ]);
  });

  it("localizes the static field titles via the deployment locale", () => {
    const input = { question: "Which permit?", options: OPTIONS, allowOther: true };
    const sv = askUserElicitParams(input, "sv");
    expect((sv.requestedSchema.properties.choice as { title?: string }).title).toBe("Svar");
    expect((sv.requestedSchema.properties.other as { title?: string }).title).toBe("Annat svar");
    const en = askUserElicitParams(input, "en");
    expect((en.requestedSchema.properties.choice as { title?: string }).title).toBe("Answer");
    expect((en.requestedSchema.properties.other as { title?: string }).title).toBe("Other");
  });
});

describe("askUserResultFromElicit — result mapping", () => {
  const input = { question: "Which permit?", options: OPTIONS, allowOther: true };

  it("resolves an accepted choice to the 'User selected' text", () => {
    const r = askUserResultFromElicit({ action: "accept", content: { choice: "building" } }, input);
    expect(r.content[0]!.text).toBe("User selected: Building permit (building)");
    expect(r.structuredContent.selected).toBe("building");
  });

  it("uses the free-text 'other' answer when no choice is set", () => {
    const r = askUserResultFromElicit(
      { action: "accept", content: { other: "food truck" } },
      input,
    );
    expect(r.content[0]!.text).toBe("User answered: food truck");
  });

  it("reports a decline without a selection", () => {
    const r = askUserResultFromElicit({ action: "decline" }, input);
    expect(r.content[0]!.text).toContain("declined");
    expect(r.structuredContent.selected).toBeUndefined();
  });

  it("reports a cancel or an empty accept as a dismissal", () => {
    expect(askUserResultFromElicit({ action: "cancel" }, input).content[0]!.text).toContain(
      "dismissed",
    );
    expect(
      askUserResultFromElicit({ action: "accept", content: {} }, input).content[0]!.text,
    ).toContain("dismissed");
  });
});

describe("knowledge ask_user — over the wire", () => {
  let httpServer: McpRouteServer;

  beforeAll(async () => {
    httpServer = await startMcpRouteServer();
  });
  afterAll(async () => {
    await httpServer.close();
    await closeQueueConnections();
  });
  beforeEach(async () => {
    await db.execute(
      sql`TRUNCATE mcp_server, service, service_channel, service_collection, api_key, api_key_collection, collection, embedding_model, embedding_cache, provider_credential RESTART IDENTITY CASCADE`,
    );
  });

  it("advertises ask_user with _meta.ui.resourceUri on tools/list (always-on)", async () => {
    const surface = await knowledgeSurface("ask_user-on");
    const out = (await runInspector({
      url: httpServer.runtimeEndpoint(surface.channelRef),
      method: "tools/list",
    })) as ToolsListResult;

    const tool = out.tools.find((t) => t.name === "ask_user");
    expect(tool).toBeDefined();
    expect(tool!._meta?.ui?.resourceUri).toBe(ASK_USER_RESOURCE_URI);
  });

  it("serves the ask_user app at its ui:// resource", async () => {
    const surface = await knowledgeSurface("ask_user-res");
    const out = (await runInspector({
      url: httpServer.runtimeEndpoint(surface.channelRef),
      method: "resources/read",
      resourceUri: ASK_USER_RESOURCE_URI,
    })) as ResourceReadResult;

    const contents = out.contents.find((c) => c.uri === ASK_USER_RESOURCE_URI);
    expect(contents?.mimeType).toBe(MCP_APP_MIME_TYPE);
    expect(contents?.text).toContain("<!doctype html>");
    expect(contents?.text).toContain("knowledge/ask_user");
    expect(contents?.text).toContain("<style>");
    expect(contents?.text).toContain(".ask_user-option");
  });

  // The proof that elicitation is NOT a noop over HTTP: a real SDK client that
  // declares the `elicitation` capability drives the full server→client
  // roundtrip across the streamable-HTTP wire (the route flips this session to
  // SSE response mode so the request can be pushed mid-tool-call). The Inspector
  // CLI can't do this — it never answers a server-initiated request.
  it("uses MCP elicitation over HTTP: ask_user asks, the client answers, the model reads the pick", async () => {
    const surface = await knowledgeSurface("ask_user-elicit");
    const client = new Client(
      { name: "elicit-client", version: "1.0.0" },
      { capabilities: { elicitation: {} } },
    );
    const received: ElicitRequest["params"][] = [];
    client.setRequestHandler(ElicitRequestSchema, (req) => {
      received.push(req.params);
      return { action: "accept", content: { choice: "building" } };
    });
    const transport = new StreamableHTTPClientTransport(
      new URL(httpServer.runtimeEndpoint(surface.channelRef)),
    );
    await client.connect(transport);
    try {
      const result = await client.callTool({
        name: "ask_user",
        arguments: { question: "Which permit?", options: OPTIONS, allowOther: true },
      });
      // The server sent exactly one elicitation/create carrying our question.
      expect(received).toHaveLength(1);
      expect(received[0]!.message).toContain("Which permit?");
      // …and the user's pick came back as the text the model reads.
      expect(toolText(result)).toBe("User selected: Building permit (building)");
    } finally {
      await client.close();
    }
  });

  it("falls back to the card/text path when the client declares no elicitation capability", async () => {
    const surface = await knowledgeSurface("ask_user-noelicit");
    // No `capabilities.elicitation` → the route keeps JSON-response mode and the
    // tool never attempts a roundtrip; it returns the text fallback instead.
    const client = new Client({ name: "plain-client", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(
      new URL(httpServer.runtimeEndpoint(surface.channelRef)),
    );
    await client.connect(transport);
    try {
      const result = await client.callTool({
        name: "ask_user",
        arguments: { question: "Which permit?", options: OPTIONS, allowOther: true },
      });
      const text = toolText(result);
      expect(text).toContain("Which permit?");
      expect(text).toContain("[parking]");
      expect(text).not.toContain("User selected");
    } finally {
      await client.close();
    }
  });

  // The playground seam: connecting with an `onElicit` handler advertises the
  // capability and sets `ctx.supportsElicitation`, so ask_user elicits over the
  // in-memory transport and the handler's answer comes back as the model text.
  it("playground client: an onElicit handler drives ask_user's elicitation roundtrip", async () => {
    const surface = await knowledgeSurface("ask_user-playground");
    const received: unknown[] = [];
    const connection = await connectChannelMcpClient({
      apiKeyId: surface.grantId,
      onElicit: async (params) => {
        received.push(params);
        return { action: "accept", content: { choice: "building" } };
      },
    });
    try {
      const result = await connection.client.callTool({
        name: "ask_user",
        arguments: { question: "Which permit?", options: OPTIONS, allowOther: true },
      });
      expect(received).toHaveLength(1);
      expect(toolText(result)).toBe("User selected: Building permit (building)");
    } finally {
      await connection.close();
    }
  });
});
