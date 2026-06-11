/**
 * In-process coverage for the code-mode gateway surface. Uses a bare McpServer +
 * InMemoryTransport with fake member tools — no DB, no real gateway. Asserts the
 * wire exposes exactly `search_docs` + `run_code`, that `search_docs` renders
 * the `codemode.*` API, and that `run_code` orchestrates the member tools.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { codeModeInstructions, registerCodeModeMetaTools } from "@/lib/mcp/code-mode";
import { captureMemberTools } from "@/lib/mcp/exposure";
import type { ToolDefinition } from "@/lib/mcp/types";

/** Code-only exposure: members stay off the wire, handlers feed the sandbox. */
function registerCodeOnly(server: McpServer, memberTools: ToolDefinition[]): void {
  const { handlers } = captureMemberTools(server, memberTools, { onWire: false });
  registerCodeModeMetaTools(server, memberTools, handlers);
}

function def(
  name: string,
  description: string,
  inputSchema: Record<string, z.ZodTypeAny>,
  handler: (args: Record<string, unknown>) => CallToolResult,
): ToolDefinition {
  return {
    name,
    title: name,
    description,
    inputSchema,
    register(server) {
      server.registerTool(
        name,
        { title: name, description, inputSchema },
        async (args: Record<string, unknown>) => handler(args),
      );
    },
  };
}

const members: ToolDefinition[] = [
  def("billing__findCustomer", "Find a customer by email.", { email: z.string() }, (args) => ({
    structuredContent: { id: "c1", email: args.email },
    content: [{ type: "text", text: JSON.stringify({ id: "c1", email: args.email }) }],
  })),
  def("billing__listInvoices", "List invoices for a customer.", { customerId: z.string() }, () => ({
    content: [
      {
        type: "text",
        text: JSON.stringify([
          { id: "i1", status: "overdue", amount: 100 },
          { id: "i2", status: "paid", amount: 50 },
          { id: "i3", status: "overdue", amount: 75 },
        ]),
      },
    ],
  })),
  // Mirrors management_op: the real value is in the text block, while
  // structuredContent wraps it in an envelope the guest should not see.
  def("billing__totals", "Compute totals.", {}, () => ({
    structuredContent: { result: [10, 20] },
    content: [{ type: "text", text: JSON.stringify([10, 20]) }],
  })),
  def("billing__deny", "Always denied.", {}, () => ({
    isError: true,
    content: [{ type: "text", text: "Forbidden: insufficient scope" }],
  })),
  // Declares input bounds the handler trusts — code mode must enforce them
  // before invoking the handler, since it bypasses registerTool validation.
  def(
    "billing__ingest",
    "Ingest 1..2 URLs.",
    { urls: z.array(z.string()).min(1).max(2) },
    (args) => ({
      content: [{ type: "text", text: JSON.stringify({ count: (args.urls as string[]).length }) }],
    }),
  ),
  // All-optional params: with nothing required, zod strip mode would accept an
  // invented key without error — the unknown-key rejection must still fire.
  def(
    "billing__listCharges",
    "List charges, paged.",
    { limit: z.number().optional(), offset: z.number().optional() },
    (args) => ({
      content: [{ type: "text", text: JSON.stringify({ page: args.offset ?? 0 }) }],
    }),
  ),
];

async function connect(memberTools: ToolDefinition[]) {
  const server = new McpServer({ name: "test-gateway", version: "0.0.0" });
  registerCodeOnly(server, memberTools);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test-client", version: "0.0.0" });
  await client.connect(clientTransport);
  return { client, close: () => client.close() };
}

async function callText(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<{ text: string; isError: boolean }> {
  const r = (await client.callTool({ name, arguments: args })) as CallToolResult;
  const text = (r.content ?? [])
    .filter((c): c is { type: "text"; text: string } => c.type === "text")
    .map((c) => c.text)
    .join("\n");
  return { text, isError: r.isError === true };
}

describe("code-mode gateway surface", () => {
  it("a connected client reads the symbol index from server instructions", async () => {
    // Mirrors how `server.ts` wires it: instructions are set on the McpServer
    // constructor, and a client receives them in the `initialize` result. This
    // is the contract the playground chat relies on to fold the index into the
    // system prompt.
    const server = new McpServer(
      { name: "test-gateway", version: "0.0.0" },
      { instructions: codeModeInstructions(members) },
    );
    registerCodeOnly(server, members);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: "test-client", version: "0.0.0" });
    await client.connect(clientTransport);
    const instructions = client.getInstructions();
    expect(instructions).toContain(
      "- codemode.billing: findCustomer, listInvoices, totals, deny, ingest, listCharges",
    );
    expect(instructions).toContain("search_docs");
    await client.close();
  });

  it("exposes exactly search_docs + run_code on the wire", async () => {
    const { client, close } = await connect(members);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["run_code", "search_docs"]);
    await close();
  });

  it("search_docs renders the codemode.* API for matching tools", async () => {
    const { client, close } = await connect(members);
    const { text } = await callText(client, "search_docs", { query: "invoices customer" });
    expect(text).toContain("declare namespace codemode");
    expect(text).toContain("namespace billing");
    expect(text).toContain("function listInvoices(args: {");
    await close();
  });

  it("search_docs with no query dumps the full small API", async () => {
    const { client, close } = await connect(members);
    const { text } = await callText(client, "search_docs", {});
    expect(text).toContain("function findCustomer(args: {");
    expect(text).toContain("function listInvoices(args: {");
    await close();
  });

  it("search_docs with no keyword match returns the full names-only index, not a dead end", async () => {
    const { client, close } = await connect(members);
    const { text } = await callText(client, "search_docs", { query: "zzz-nonexistent-capability" });
    expect(text).toContain("COMPLETE");
    expect(text).toContain(
      "- codemode.billing: findCustomer, listInvoices, totals, deny, ingest, listCharges",
    );
    // index only — not a "try broader keywords" dead end, and not full signatures
    expect(text).not.toContain("try broader");
    expect(text).not.toContain("function findCustomer(");
    await close();
  });

  it("run_code orchestrates member tools (join + filter + map)", async () => {
    const { client, close } = await connect(members);
    const { text, isError } = await callText(client, "run_code", {
      code: `
        const c = await codemode.billing.findCustomer({ email: "alice@example.com" });
        const inv = await codemode.billing.listInvoices({ customerId: c.id });
        return inv.filter(i => i.status === "overdue").map(i => i.id);
      `,
    });
    expect(isError).toBe(false);
    expect(JSON.parse(text)).toEqual(["i1", "i3"]);
    await close();
  });

  it("run_code surfaces a sandbox error as isError", async () => {
    const { client, close } = await connect(members);
    const { text, isError } = await callText(client, "run_code", {
      code: `return missingGlobal.x;`,
    });
    expect(isError).toBe(true);
    expect(text).toContain("Error:");
    await close();
  });

  it("run_code unwraps the structuredContent result envelope", async () => {
    const { client, close } = await connect(members);
    const { text } = await callText(client, "run_code", {
      code: `return await codemode.billing.totals();`,
    });
    expect(JSON.parse(text)).toEqual([10, 20]);
    await close();
  });

  it("validates member-tool input against its schema before calling the handler", async () => {
    const { client, close } = await connect(members);
    const { text, isError } = await callText(client, "run_code", {
      code: `try { await codemode.billing.ingest({ urls: [] }); return "NO ERROR"; }
             catch (e) { return e.message; }`,
    });
    expect(isError).toBe(false);
    expect(text).not.toContain("NO ERROR");
    expect(text.toLowerCase()).toContain("invalid arguments");
    await close();
  });

  it("names invented keys (and the expected set) in the arg-validation error", async () => {
    const { client, close } = await connect(members);
    const { text } = await callText(client, "run_code", {
      // `customer` isn't a param of findCustomer (it's `email`); zod silently
      // strips it, so the bare error wouldn't mention it — the hint must.
      code: `try { await codemode.billing.findCustomer({ customer: "a@b.c" }); return "NO ERROR"; }
             catch (e) { return e.message; }`,
    });
    expect(text).not.toContain("NO ERROR");
    expect(text).toContain("unexpected argument(s) `customer`");
    expect(text).toContain("expected: `email`");
    await close();
  });

  it("rejects an invented key even when every declared param is optional", async () => {
    const { client, close } = await connect(members);
    // The pagination trap: `cursor` isn't a param of listCharges, and with
    // limit/offset both optional a strip-mode parse would succeed silently —
    // returning page 1 again instead of erroring.
    const { text } = await callText(client, "run_code", {
      code: `try { await codemode.billing.listCharges({ cursor: null }); return "NO ERROR"; }
             catch (e) { return e.message; }`,
    });
    expect(text).not.toContain("NO ERROR");
    expect(text).toContain("unexpected argument(s) `cursor`");
    expect(text).toContain("expected: `limit`, `offset`");
    await close();
  });

  it("passes schema-valid input through to the handler", async () => {
    const { client, close } = await connect(members);
    const { text } = await callText(client, "run_code", {
      code: `return await codemode.billing.ingest({ urls: ["https://a", "https://b"] });`,
    });
    expect(JSON.parse(text)).toEqual({ count: 2 });
    await close();
  });

  it("codeModeInstructions advertises a names-only index of every member tool", () => {
    const text = codeModeInstructions(members);
    expect(text).toContain("code mode");
    expect(text).toContain("search_docs");
    expect(text).toContain("run_code");
    expect(text).toContain(`Available tools (${members.length})`);
    expect(text).toContain(
      "- codemode.billing: findCustomer, listInvoices, totals, deny, ingest, listCharges",
    );
    // index only — no full signatures
    expect(text).not.toContain("function findCustomer(");
  });

  it("combined exposure (onWire) registers members AND the code meta-tools", async () => {
    const server = new McpServer({ name: "test-gateway", version: "0.0.0" });
    const { handlers } = captureMemberTools(server, members, { onWire: true });
    registerCodeModeMetaTools(server, members, handlers);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: "test-client", version: "0.0.0" });
    await client.connect(clientTransport);
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    expect(names).toContain("run_code");
    expect(names).toContain("search_docs");
    expect(names).toContain("billing__findCustomer");
    // Both paths reach the same member: directly on the wire...
    const direct = (await client.callTool({
      name: "billing__totals",
      arguments: {},
    })) as CallToolResult;
    expect(direct.isError ?? false).toBe(false);
    // ...and from inside the sandbox.
    const viaCode = await callText(client, "run_code", {
      code: `return await codemode.billing.totals();`,
    });
    expect(JSON.parse(viaCode.text)).toEqual([10, 20]);
    await client.close();
  });

  it("propagates a member tool error message to a guest catch", async () => {
    const { client, close } = await connect(members);
    const { text, isError } = await callText(client, "run_code", {
      code: `try { await codemode.billing.deny(); } catch (e) { return e.message; }`,
    });
    expect(isError).toBe(false);
    expect(text).toContain("Forbidden: insufficient scope");
    await close();
  });
});
