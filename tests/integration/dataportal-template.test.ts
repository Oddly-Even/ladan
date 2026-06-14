/**
 * Dataportal template end-to-end:
 *
 *   1. Stand up a stub EntryStore registry (plain node:http — the search URL
 *      carries a dynamic Solr query string, so the path-keyed fixture-server
 *      doesn't fit) and point `DATAPORTAL_BASE_URL` at it.
 *   2. Register an MCP server from the `dataportal` template.
 *   3. Connect an in-memory MCP client; `search_dataportal` returns structured
 *      hits (publisher resolved locally from the municipality registry) and
 *      `get_dataportal_dataset` returns the entry's DCAT export as structured
 *      JSON (distributions plus every RDF property).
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
const STOCKHOLM_ORG_URI = "http://dataportal.se/organisation/SE2120000142";
const PUBLISHER_FACET_FIELD = "metadata.predicate.uri.9259d4c1";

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
  facetFields: [
    {
      name: PUBLISHER_FACET_FIELD,
      values: [
        { name: STOCKHOLM_ORG_URI, count: 287 },
        { name: ORG_URI, count: 1 },
      ],
    },
    {
      // accessRights
      name: "metadata.predicate.uri.23fc4665",
      values: [
        {
          name: "http://publications.europa.eu/resource/authority/access-right/PUBLIC",
          count: 1,
        },
      ],
    },
    {
      // hvdCategory
      name: "metadata.predicate.uri.a8c277a7",
      values: [{ name: "http://data.europa.eu/bna/c_dd313021", count: 1 }],
    },
  ],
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
  it("searches the registry and returns one entry's metadata as JSON", async () => {
    const mcp = await createMcpServerFromTemplate({
      slug: "dataportal-mcp",
      name: "Dataportal MCP",
      templateId: "dataportal",
      parameterValues: {},
    });

    const { client } = await connectedClient(mcp.id);

    const tools = await client.listTools();
    // ask_user is always-on on every end-user template.
    expect(tools.tools.map((t) => t.name).sort()).toEqual([
      "ask_user",
      "find_dataportal_organisations",
      "get_dataportal_dataset",
      "search_dataportal",
    ]);

    const search = await client.callTool({
      name: "search_dataportal",
      arguments: { query: "sopschema" },
    });
    const payload = JSON.parse(textPayload(search)) as {
      total: number;
      has_more: boolean;
      facets?: unknown;
      results: Array<Record<string, unknown>>;
    };
    expect(payload.total).toBe(1);
    expect(payload.has_more).toBe(false);
    expect(payload.facets).toBeUndefined();
    expect(payload.results[0]).toMatchObject({
      title: "Sopschema Sundsvall",
      // Resolved locally from the municipality registry, no registry call.
      publisher: "Sundsvalls kommun",
      publisher_uri: ORG_URI,
      formats: ["application/json"],
      resource_types: ["dataset"],
      resource_uri: DATASET_URI,
      context_id: "61",
      entry_id: "6752",
      dataportal_url: "https://www.dataportal.se/datasets/61_6752",
    });

    const detail = await client.callTool({
      name: "get_dataportal_dataset",
      arguments: { context_id: "61", entry_id: "6752" },
    });
    const detailPayload = JSON.parse(textPayload(detail)) as {
      resource_uri: string;
      dataportal_url: string;
      metadata: { distributions: Array<Record<string, unknown>> };
      properties: Array<{ predicate: string; values: Array<{ text: string; href?: string }> }>;
    };
    expect(detailPayload.resource_uri).toBe(DATASET_URI);
    expect(detailPayload.dataportal_url).toBe("https://www.dataportal.se/datasets/61_6752");
    expect("markdown" in detailPayload).toBe(false);
    expect(detailPayload.metadata.distributions[0]).toMatchObject({
      accessUrl: "https://api.sundsvall.se/Garbage/2281/schedules",
      mediaType: "application/json",
    });
    const properties = new Map(detailPayload.properties.map((p) => [p.predicate, p.values]));
    expect(properties.get("dcterms:conformsTo")).toEqual([
      {
        text: "https://api.sundsvall.se/Garbage/api-docs",
        href: "https://api.sundsvall.se/Garbage/api-docs",
      },
    ]);
    expect(properties.get("dcterms:publisher")).toEqual([
      { text: "Sundsvalls kommun", href: ORG_URI },
    ]);
  });

  it('treats an empty publisher pin as unset (the create dialog seeds strings with "")', async () => {
    const mcp = await createMcpServerFromTemplate({
      slug: "dataportal-blank-pin-mcp",
      name: "Dataportal Blank Pin MCP",
      templateId: "dataportal",
      parameterValues: { publisherOrgNumber: "" },
    });

    const { client } = await connectedClient(mcp.id);
    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name)).toContain("find_dataportal_organisations");
  });

  it("expands filter codes into the registry's IRI clauses", async () => {
    const mcp = await createMcpServerFromTemplate({
      slug: "dataportal-filter-mcp",
      name: "Dataportal Filter MCP",
      templateId: "dataportal",
      parameterValues: {},
    });

    const requests: string[] = [];
    registry.prependListener("request", (req) => {
      if (req.url) requests.push(req.url);
    });

    const { client } = await connectedClient(mcp.id);
    await client.callTool({
      name: "search_dataportal",
      arguments: {
        publishers: ["2120002411"],
        publisher_types: ["LocalAuthority"],
        themes: ["ENVI"],
        frequencies: ["ANNUAL"],
        hvd_categories: ["companies"],
        access_rights: ["public"],
        offset: 30,
      },
    });

    const searchUrl = decodeURIComponent(requests.find((u) => u.startsWith("/store/search"))!);
    expect(searchUrl).toContain(
      "metadata.predicate.uri.9259d4c1:http\\://dataportal.se/organisation/SE2120002411",
    );
    expect(searchUrl).toContain(
      "related.metadata.predicate.uri.d14a9e5e:http\\://purl.org/adms/publishertype/LocalAuthority",
    );
    expect(searchUrl).toContain(
      "metadata.predicate.uri.0ce6b231:http\\://publications.europa.eu/resource/authority/data-theme/ENVI",
    );
    expect(searchUrl).toContain(
      "metadata.predicate.uri.ede522fd:http\\://publications.europa.eu/resource/authority/frequency/ANNUAL",
    );
    expect(searchUrl).toContain(
      "metadata.predicate.uri.a8c277a7:http\\://data.europa.eu/bna/c_dd313021",
    );
    expect(searchUrl).toContain(
      "metadata.predicate.uri.23fc4665:http\\://publications.europa.eu/resource/authority/access-right/PUBLIC",
    );
    expect(searchUrl).toContain("offset=30");
  });

  it("returns facet counts with resolved publisher labels on request", async () => {
    const mcp = await createMcpServerFromTemplate({
      slug: "dataportal-facet-mcp",
      name: "Dataportal Facet MCP",
      templateId: "dataportal",
      parameterValues: {},
    });

    const { client } = await connectedClient(mcp.id);
    const search = await client.callTool({
      name: "search_dataportal",
      arguments: { include_facets: true },
    });
    const payload = JSON.parse(textPayload(search)) as {
      facets: Record<string, { values: Array<Record<string, unknown>>; total_values: number }>;
    };
    expect(payload.facets.publisher).toEqual({
      values: [
        { value: STOCKHOLM_ORG_URI, label: "Stockholms stad", count: 287 },
        { value: ORG_URI, label: "Sundsvalls kommun", count: 1 },
      ],
      total_values: 2,
    });
    // Facet values round-trip into the filter inputs: access-right IRIs map
    // to the enum codes, opaque HVD IRIs carry their friendly code as label.
    expect(payload.facets.access_rights).toEqual({
      values: [{ value: "public", count: 1 }],
      total_values: 1,
    });
    expect(payload.facets.hvd_category).toEqual({
      values: [{ value: "http://data.europa.eu/bna/c_dd313021", label: "companies", count: 1 }],
      total_values: 1,
    });
  });

  it("finds publisher organisations by name fragment", async () => {
    const mcp = await createMcpServerFromTemplate({
      slug: "dataportal-org-mcp",
      name: "Dataportal Org MCP",
      templateId: "dataportal",
      parameterValues: {},
    });

    const { client } = await connectedClient(mcp.id);

    const all = await client.callTool({
      name: "find_dataportal_organisations",
      arguments: {},
    });
    const allPayload = JSON.parse(textPayload(all)) as {
      total: number;
      has_more: boolean;
      results: Array<Record<string, unknown>>;
    };
    expect(allPayload.total).toBe(2);
    expect(allPayload.has_more).toBe(false);
    // Count-ordered, like the portal's facet.
    expect(allPayload.results[0]).toMatchObject({
      name: "Stockholms stad",
      uri: STOCKHOLM_ORG_URI,
      org_number: "2120000142",
      dataset_count: 287,
    });

    const filtered = await client.callTool({
      name: "find_dataportal_organisations",
      arguments: { query: "sundsvall" },
    });
    const filteredPayload = JSON.parse(textPayload(filtered)) as {
      total: number;
      results: Array<Record<string, unknown>>;
    };
    expect(filteredPayload.total).toBe(1);
    expect(filteredPayload.results[0]).toMatchObject({
      name: "Sundsvalls kommun",
      uri: ORG_URI,
      org_number: "2120002411",
      dataset_count: 1,
    });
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

    // A pinned server gets no organisation lookup — the pin overrides it.
    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name)).not.toContain("find_dataportal_organisations");

    await client.callTool({ name: "search_dataportal", arguments: {} });

    const searchUrl = requests.find((u) => u.startsWith("/store/search"));
    expect(searchUrl).toBeTruthy();
    expect(decodeURIComponent(searchUrl!)).toContain(
      "metadata.predicate.uri.9259d4c1:http\\://dataportal.se/organisation/SE2120002411",
    );
  });
});
