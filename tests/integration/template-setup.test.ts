import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { inArray, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { resourceTag } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import { closeQueueConnections } from "@/lib/queue/queues";
import {
  createTemplateBackedMcpSetup,
  loadTemplateSetupReadinessForServer,
  TemplateSetupError,
} from "@/lib/mcp/template-setup";
import { authzFromActor } from "@/lib/auth/authz-context";
import { listMcpTemplates } from "@/lib/mcp/templates";
import "@/mcp-templates";

const DIM = 1536;
const adminAuthz = authzFromActor({ kind: "operator", userId: "u1", role: "admin" });

let fixtureServer: { url: string; close: () => Promise<void> } | null = null;

afterAll(async () => {
  if (fixtureServer) await fixtureServer.close();
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE resource_tag, mcp_server, collection, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk RESTART IDENTITY CASCADE`,
  );
  if (fixtureServer) {
    await fixtureServer.close();
    fixtureServer = null;
  }
});

function startFixtureServer(): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server: Server = createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        "<html><head><meta name='generator' content='Open ePlatform'></head><body></body></html>",
      );
    });
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${port}/`,
        close: () =>
          new Promise<void>((resolveClose, reject) =>
            server.close((err) => (err ? reject(err) : resolveClose())),
          ),
      });
    });
  });
}

async function createModel() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "setup-cred",
    apiKey: "sk-test-setup-XXXX",
  });
  return createEmbeddingModel({
    name: "setup-model",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
}

function baseInput(url: string, modelId: string, suffix: string) {
  return {
    templateId: "open-eplatform",
    parameterValues: { municipalityName: "Sundsvall" },
    source: { url },
    collection: {
      mode: "create" as const,
      slug: `setup-${suffix}`,
      name: `Setup ${suffix}`,
      embeddingModelId: modelId,
    },
    mcp: {
      slug: `setup-${suffix}-mcp`,
      name: `Setup ${suffix} MCP`,
      auth: { mode: "api_key" as const },
    },
  };
}

describe("template-backed MCP setup", () => {
  it("has setup metadata on every bundled template", () => {
    const templates = listMcpTemplates();

    expect(templates.length).toBeGreaterThan(0);
    expect(templates.map((template) => [template.id, template.setup?.kind])).toEqual(
      expect.arrayContaining([
        ["knowledge", "parameter_form"],
        ["file-workbench", "parameter_form"],
        ["grounding", "parameter_form"],
        ["open-eplatform", "collection_source"],
      ]),
    );
    expect(templates.every((template) => Boolean(template.setup))).toBe(true);
  });

  it("creates a parameter-form template without provisioning collection data", async () => {
    const result = await createTemplateBackedMcpSetup(adminAuthz, {
      templateId: "grounding",
      parameterValues: {
        organization_name: "Oddly Even",
        language: "sv-SE",
        timezone: "Europe/Stockholm",
      },
      mcp: {
        slug: "setup-grounding-mcp",
        name: "Setup grounding MCP",
        auth: { mode: "api_key" },
      },
    });

    expect(result.collection).toBeNull();
    expect(result.source).toBeNull();
    expect(result.run).toBeNull();
    expect(result.runState).toBe("not-applicable");
    expect(result.mcpServer.templateId).toBe("grounding");
    expect(result.mcpServer.parameterValues).toMatchObject({
      organization_name: "Oddly Even",
    });

    const tags = await db.select().from(resourceTag);
    expect(tags).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          resourceType: "mcp_server",
          resourceId: result.mcpServer.id,
          key: "template:grounding",
        }),
      ]),
    );
  });

  it("creates collection, source, MCP server, and queued run for a setup template", async () => {
    fixtureServer = await startFixtureServer();
    const model = await createModel();

    const result = await createTemplateBackedMcpSetup(
      adminAuthz,
      baseInput(fixtureServer.url, model.id, "new"),
    );

    expect(result.collection?.slug).toBe("setup-new");
    expect(result.source?.crawlType).toBe("open_eplatform");
    expect(result.mcpServer.templateId).toBe("open-eplatform");
    expect(result.mcpServer.parameterValues).toMatchObject({
      municipalityName: "Sundsvall",
      collection: "setup-new",
    });
    expect(result.runState).toBe("queued");
    expect(result.run?.status).toBe("queued");

    const readiness = await loadTemplateSetupReadinessForServer(result.mcpServer);
    expect(readiness?.state).toBe("queued");
    expect(readiness?.source?.id).toBe(result.source?.id);

    const tags = await db
      .select()
      .from(resourceTag)
      .where(
        inArray(resourceTag.resourceId, [
          result.collection!.id,
          result.source!.id,
          result.mcpServer.id,
        ]),
      );
    expect(tags).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          resourceType: "collection",
          resourceId: result.collection!.id,
          key: "mcp_generated",
        }),
        expect.objectContaining({
          resourceType: "collection",
          resourceId: result.collection!.id,
          key: "dedicated",
        }),
        expect.objectContaining({
          resourceType: "collection",
          resourceId: result.collection!.id,
          key: "open_eplatform",
        }),
        expect.objectContaining({
          resourceType: "crawl_source",
          resourceId: result.source!.id,
          key: "mcp_generated",
        }),
        expect.objectContaining({
          resourceType: "mcp_server",
          resourceId: result.mcpServer.id,
          key: "open_eplatform",
        }),
      ]),
    );
  });

  it("reuses an empty dedicated collection", async () => {
    fixtureServer = await startFixtureServer();
    const model = await createModel();
    const col = await createCollection({
      slug: "empty-reuse",
      name: "Empty reuse",
      embeddingModelId: model.id,
    });

    const result = await createTemplateBackedMcpSetup(adminAuthz, {
      ...baseInput(fixtureServer.url, model.id, "reuse"),
      collection: { mode: "reuse", slug: col.slug },
    });

    expect(result.collection?.id).toBe(col.id);
    expect(result.source?.crawlType).toBe("open_eplatform");
    expect(result.runState).toBe("queued");
  });

  it("rejects a mixed collection", async () => {
    fixtureServer = await startFixtureServer();
    const model = await createModel();
    const col = await createCollection({
      slug: "mixed-reuse",
      name: "Mixed reuse",
      embeddingModelId: model.id,
    });
    await createCrawlSourceForCollection(col.slug, {
      url: `${fixtureServer.url}?generic=1`,
      crawlType: "crawl",
      depth: 0,
    });

    await expect(
      createTemplateBackedMcpSetup(adminAuthz, {
        ...baseInput(fixtureServer.url, model.id, "mixed"),
        collection: { mode: "reuse", slug: col.slug },
      }),
    ).rejects.toMatchObject({
      code: "collection_mixed_sources",
    } satisfies Partial<TemplateSetupError>);
  });

  it("rejects an existing source with another crawl type", async () => {
    fixtureServer = await startFixtureServer();
    const model = await createModel();
    const col = await createCollection({
      slug: "source-conflict",
      name: "Source conflict",
      embeddingModelId: model.id,
    });
    await createCrawlSourceForCollection(col.slug, {
      url: fixtureServer.url,
      crawlType: "crawl",
      depth: 0,
    });

    await expect(
      createTemplateBackedMcpSetup(adminAuthz, baseInput(fixtureServer.url, model.id, "conflict")),
    ).rejects.toMatchObject({ code: "source_type_conflict" } satisfies Partial<TemplateSetupError>);
  });

  it("treats an already active run as a non-fatal setup result", async () => {
    fixtureServer = await startFixtureServer();
    const model = await createModel();

    const first = await createTemplateBackedMcpSetup(
      adminAuthz,
      baseInput(fixtureServer.url, model.id, "active"),
    );
    expect(first.runState).toBe("queued");

    const second = await createTemplateBackedMcpSetup(adminAuthz, {
      ...baseInput(fixtureServer.url, model.id, "active-two"),
      collection: { mode: "reuse", slug: first.collection!.slug },
    });

    expect(second.source?.id).toBe(first.source?.id);
    expect(second.runState).toBe("already-active");
    expect(second.run?.id).toBe(first.run?.id);
  });
});
