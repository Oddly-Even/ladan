/**
 * Dataportal template end-to-end:
 *
 *   1. Stand up a stub EntryStore registry (plain node:http — the search URL
 *      carries a dynamic Solr query string, so the path-keyed fixture-server
 *      doesn't fit) and point `DATAPORTAL_BASE_URL` at it.
 *   2. Register an MCP server from the `dataportal` template.
 *   3. Connect an in-memory MCP client; `search_dataportal` returns structured
 *      hits (publisher resolved locally from the municipality registry) and
 *      `get_dataportal_dataset` renders the entry's DCAT export as markdown.
 */
import { createServer, type Server } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createMcpServerInstance } from "@/lib/mcp/server";
import { createMcpServerFromTemplate } from "@/lib/mcp/mcp-servers";
import { closeQueueConnections } from "@/lib/queue/queues";
import "@/mcp-templates";

const DATASET_URI = "https://api.sundsvall.se/Garbage/datasets/dcat#dataset";
const ORG_URI = "http://dataportal.se/organisation/SE2120002411";

const SEARCH_RESPONSE = {
  results: 1,
  offset: 0,
  limit: 10,
  resource: {
    children: [
      {
        contextId: "61",
        entryId: "6752",
        info: {
          "https://example.test/store/61/entry/6752": {
            "http://entrystore.org/terms/resource": [{ type: "uri", value: DATASET_URI }],
          },
        },
        metadata: {
          [DATASET_URI]: {
            "http://www.w3.org/1999/02/22-rdf-syntax-ns#type": [
              { type: "uri", value: "http://www.w3.org/ns/dcat#Dataset" },
            ],
            "http://purl.org/dc/terms/title": [
              { type: "literal", lang: "sv", value: "Sopschema Sundsvall" },
            ],
            "http://purl.org/dc/terms/description": [
              { type: "literal", lang: "sv", value: "Schemalagd sophämtning." },
            ],
            "http://purl.org/dc/terms/format": [{ type: "literal", value: "application/json" }],
            "http://purl.org/dc/terms/publisher": [{ type: "uri", value: ORG_URI }],
          },
        },
      },
    ],
  },
  facetFields: [],
};

const METADATA_TURTLE = `@prefix dcat: <http://www.w3.org/ns/dcat#> .
@prefix dct: <http://purl.org/dc/terms/> .
@prefix foaf: <http://xmlns.com/foaf/0.1/> .

<${DATASET_URI}> a dcat:Dataset ;
  dct:title "Sopschema Sundsvall"@sv ;
  dct:description "Schemalagd sophämtning."@sv ;
  dct:publisher <${ORG_URI}> ;
  dct:conformsTo <https://api.sundsvall.se/Garbage/api-docs> ;
  dcat:distribution <https://api.sundsvall.se/Garbage/datasets/dcat/distribution> .

<${ORG_URI}> a foaf:Agent ;
  foaf:name "Sundsvalls kommun"@sv .

<https://api.sundsvall.se/Garbage/datasets/dcat/distribution> a dcat:Distribution ;
  dct:title "Sopschema JSON API"@sv ;
  dct:format "application/json" ;
  dcat:accessURL <https://api.sundsvall.se/Garbage/2281/schedules> .
`;

let registry: Server;
let registryUrl: string;

function startStubRegistry(): Promise<void> {
  registry = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === "/store/search") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(SEARCH_RESPONSE));
    } else if (url.pathname === "/store/61/metadata/6752") {
      res.writeHead(200, { "content-type": "text/turtle; charset=UTF-8" });
      res.end(METADATA_TURTLE);
    } else {
      res.writeHead(404).end();
    }
  });
  return new Promise((resolve) => {
    registry.listen(0, "127.0.0.1", () => {
      const addr = registry.address();
      if (addr && typeof addr === "object") registryUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
}

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE mcp_server RESTART IDENTITY CASCADE`);
  await startStubRegistry();
  process.env.DATAPORTAL_BASE_URL = registryUrl;
});

afterEach(async () => {
  delete process.env.DATAPORTAL_BASE_URL;
  await new Promise((resolve) => registry.close(resolve));
});

type CallToolText = { content: Array<{ type: string; text?: string }> };
function textPayload(result: unknown): string {
  const first = (result as CallToolText).content[0]!;
  if (first.type !== "text" || typeof first.text !== "string") {
    throw new Error("expected text content");
  }
  return first.text;
}

async function connectedClient(mcpServerId: string) {
  const server = await createMcpServerInstance({
    mcpServerId,
    ctx: {
      mcpServerId,
      mcpServerSlug: "test",
      publicBaseUrl: "http://localhost:3001",
      caller: null,
    },
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await client.connect(clientTransport);
  return { client };
}

describe("template-backed MCP server (dataportal template)", () => {
  it("searches the registry and renders one entry as markdown", async () => {
    const mcp = await createMcpServerFromTemplate({
      slug: "dataportal-mcp",
      name: "Dataportal MCP",
      templateId: "dataportal",
      parameterValues: {},
    });

    const { client } = await connectedClient(mcp.id);

    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name).sort()).toEqual([
      "get_dataportal_dataset",
      "search_dataportal",
    ]);

    const search = await client.callTool({
      name: "search_dataportal",
      arguments: { query: "sopschema" },
    });
    const payload = JSON.parse(textPayload(search)) as {
      total: number;
      results: Array<Record<string, unknown>>;
    };
    expect(payload.total).toBe(1);
    expect(payload.results[0]).toMatchObject({
      title: "Sopschema Sundsvall",
      // Resolved locally from the municipality registry, no registry call.
      publisher: "Sundsvalls kommun",
      formats: ["application/json"],
      resource_types: ["dataset"],
      context_id: "61",
      entry_id: "6752",
      dataportal_url: "https://www.dataportal.se/datasets/61_6752",
    });

    const detail = await client.callTool({
      name: "get_dataportal_dataset",
      arguments: { context_id: "61", entry_id: "6752" },
    });
    const markdown = textPayload(detail);
    expect(markdown).toContain("# Sopschema Sundsvall");
    expect(markdown).toContain("Utgivare: Sundsvalls kommun");
    expect(markdown).toContain("API-dokumentation: https://api.sundsvall.se/Garbage/api-docs");
    expect(markdown).toContain("https://api.sundsvall.se/Garbage/2281/schedules");
  });

  it("pins searches to the configured publisher", async () => {
    const mcp = await createMcpServerFromTemplate({
      slug: "dataportal-sundsvall-mcp",
      name: "Dataportal Sundsvall MCP",
      templateId: "dataportal",
      parameterValues: { publisherOrgNumber: "2120002411" },
    });

    const requests: string[] = [];
    registry.prependListener("request", (req) => {
      if (req.url) requests.push(req.url);
    });

    const { client } = await connectedClient(mcp.id);
    await client.callTool({ name: "search_dataportal", arguments: {} });

    const searchUrl = requests.find((u) => u.startsWith("/store/search"));
    expect(searchUrl).toBeTruthy();
    expect(decodeURIComponent(searchUrl!)).toContain(
      "metadata.predicate.uri.9259d4c1:http\\://dataportal.se/organisation/SE2120002411",
    );
  });
});
