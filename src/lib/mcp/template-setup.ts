import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { type DB, db } from "@/lib/db/client";
import {
  collection,
  collectionSource,
  crawlRun,
  crawlSource,
  dataSource,
  embeddingModel,
  sourceDocument,
} from "@/lib/db/schema";
import { canonicalizeSourceUrl } from "@/lib/crawler/canonical-url";
import { provisionMcpFromTemplate } from "@/lib/mcp/provisioning";
import { getMcpTemplate } from "@/lib/mcp/templates";
import { buildParameterSchema } from "@/lib/mcp/templates/schema";
import { enqueueRun } from "@/lib/sources/crawl-runs";
import { addResourceTags, SYSTEM_RESOURCE_TAGS } from "@/lib/resource-tags";
import type { ResourceTagInput } from "@/lib/resource-tags";
import type { CollectionPublic } from "@/lib/providers/collections";
import type { McpServerAuthInput, McpServerPublic } from "@/lib/mcp/mcp-servers";
import type { CrawlRunRow, CrawlSourceRow } from "@/lib/providers/types";
import type { CollectionSourceTemplateSetup } from "@/lib/mcp/templates";
import type { McpToolOverrides } from "@/lib/mcp/tool-overrides";
import "@/mcp-templates";

export type TemplateSetupCollectionMode =
  | { mode: "create"; slug: string; name: string; embeddingModelId: string }
  | { mode: "reuse"; slug: string };

export type CreateTemplateSetupInput = {
  templateId: string;
  parameterValues: Record<string, unknown>;
  source?: { url: string };
  collection?: TemplateSetupCollectionMode;
  runOnCreate?: boolean;
  mcp: {
    slug: string;
    name: string;
    toolOverrides?: McpToolOverrides;
    auth?: McpServerAuthInput;
  };
};

export type CreateTemplateSetupResult = {
  collection: CollectionPublic | null;
  source: Omit<CrawlSourceRow, "httpAuthPassEncrypted"> | null;
  mcpServer: McpServerPublic;
  run: CrawlRunRow | null;
  runState: "queued" | "already-active" | "not-queued" | "not-applicable";
};

export class TemplateSetupError extends Error {
  constructor(
    readonly code:
      | "template_not_found"
      | "template_has_no_setup"
      | "collection_required"
      | "source_required"
      | "collection_not_found"
      | "collection_mixed_sources"
      | "source_type_conflict"
      | "embedding_model_not_found",
    message: string,
  ) {
    super(message);
    this.name = "TemplateSetupError";
  }
}

type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];

function sourcePublic(row: CrawlSourceRow): Omit<CrawlSourceRow, "httpAuthPassEncrypted"> {
  const { httpAuthPassEncrypted: _drop, ...rest } = row;
  return rest;
}

async function assertEmbeddingModelExists(tx: Tx, embeddingModelId: string): Promise<void> {
  const [row] = await tx
    .select({ id: embeddingModel.id })
    .from(embeddingModel)
    .where(eq(embeddingModel.id, embeddingModelId))
    .limit(1);
  if (!row) {
    throw new TemplateSetupError(
      "embedding_model_not_found",
      `embedding_model ${embeddingModelId} not found`,
    );
  }
}

async function loadCollectionBySlug(tx: Tx, slug: string): Promise<CollectionPublic | null> {
  const [row] = await tx.select().from(collection).where(eq(collection.slug, slug)).limit(1);
  return row ?? null;
}

async function assertDedicatedCollection(
  tx: Tx,
  collectionId: string,
  setup: CollectionSourceTemplateSetup,
): Promise<void> {
  const sourceTypes = await tx
    .select({ crawlType: crawlSource.crawlType })
    .from(collectionSource)
    .innerJoin(crawlSource, eq(crawlSource.id, collectionSource.crawlSourceId))
    .where(eq(collectionSource.collectionId, collectionId));

  if (sourceTypes.some((s) => s.crawlType !== setup.requiredCrawlType)) {
    throw new TemplateSetupError(
      "collection_mixed_sources",
      `Template ${setup.kind} requires an empty collection or a collection with only ${setup.requiredCrawlType} sources`,
    );
  }
}

async function latestActiveRunForSource(sourceId: string): Promise<CrawlRunRow | null> {
  const [row] = await db
    .select()
    .from(crawlRun)
    .where(
      and(eq(crawlRun.crawlSourceId, sourceId), inArray(crawlRun.status, ["queued", "running"])),
    )
    .orderBy(desc(crawlRun.createdAt))
    .limit(1);
  return row ?? null;
}

export async function createTemplateBackedMcpSetup(
  input: CreateTemplateSetupInput,
): Promise<CreateTemplateSetupResult> {
  const template = getMcpTemplate(input.templateId);
  if (!template)
    throw new TemplateSetupError("template_not_found", `unknown template: ${input.templateId}`);

  if (!template.setup || template.setup.kind === "parameter_form") {
    const mcpServer = await provisionMcpFromTemplate({
      slug: input.mcp.slug,
      name: input.mcp.name,
      templateId: input.templateId,
      parameterValues: input.parameterValues,
      toolOverrides: input.mcp.toolOverrides,
      auth: input.mcp.auth,
    });
    return { collection: null, source: null, mcpServer, run: null, runState: "not-applicable" };
  }

  if (template.setup.kind !== "collection_source") {
    throw new TemplateSetupError("template_has_no_setup", `unsupported setup for ${template.id}`);
  }
  if (!input.collection)
    throw new TemplateSetupError("collection_required", "collection setup required");
  // A brand-new collection needs a first source to be useful; reusing an
  // existing (already-populated) collection does not — the source is optional
  // there, so the operator can just point the server at a collection they
  // already filled via the normal add-source flow.
  const wantsSource = Boolean(input.source?.url);
  if (input.collection.mode === "create" && !wantsSource) {
    throw new TemplateSetupError("source_required", "source setup required");
  }

  const canonicalUrl = wantsSource ? await canonicalizeSourceUrl(input.source!.url) : null;
  const setup = template.setup;

  const created = await db.transaction(async (tx) => {
    let collectionRow: CollectionPublic;
    const collectionCreated = input.collection!.mode === "create";
    if (input.collection!.mode === "create") {
      await assertEmbeddingModelExists(tx, input.collection!.embeddingModelId);
      const [inserted] = await tx
        .insert(collection)
        .values({
          slug: input.collection!.slug,
          name: input.collection!.name,
          embeddingModelId: input.collection!.embeddingModelId,
        })
        .returning();
      if (!inserted) throw new Error("insert returned no collection row");
      collectionRow = inserted;
    } else {
      const existing = await loadCollectionBySlug(tx, input.collection!.slug);
      if (!existing) {
        throw new TemplateSetupError(
          "collection_not_found",
          `collection ${input.collection!.slug} not found`,
        );
      }
      await assertDedicatedCollection(tx, existing.id, setup);
      collectionRow = existing;
    }

    let sourceRow: CrawlSourceRow | null = null;
    let sourceCreated = false;
    if (canonicalUrl) {
      const [existingSource] = await tx
        .select()
        .from(crawlSource)
        .where(eq(crawlSource.url, canonicalUrl))
        .limit(1);

      if (existingSource) {
        if (existingSource.crawlType !== setup.requiredCrawlType) {
          throw new TemplateSetupError(
            "source_type_conflict",
            `A ${existingSource.crawlType} source already exists for this URL`,
          );
        }
        sourceRow = existingSource;
      } else {
        const [insertedSource] = await tx
          .insert(crawlSource)
          .values({
            url: canonicalUrl,
            crawlType: setup.requiredCrawlType,
            depth: setup.sourceDefaults.depth,
            crawlScope: setup.sourceDefaults.crawlScope,
            indexLinkedFiles: setup.sourceDefaults.indexLinkedFiles,
            excludeUrlPatterns: setup.sourceDefaults.excludeUrlPatterns ?? [],
            nextRefreshAt: sql`NOW() + (random() * interval '30 minutes')`,
          })
          .returning();
        if (!insertedSource) throw new Error("insert returned no crawl_source row");
        sourceRow = insertedSource;
        sourceCreated = true;
      }

      await tx
        .insert(collectionSource)
        .values({ collectionId: collectionRow.id, crawlSourceId: sourceRow.id })
        .onConflictDoNothing();
    }

    const parameterValues = {
      ...input.parameterValues,
      [setup.collectionParam]: collectionRow.slug,
    };
    const parsed = buildParameterSchema(template).parse(parameterValues);

    const mcpServer = await provisionMcpFromTemplate(
      {
        slug: input.mcp.slug,
        name: input.mcp.name,
        templateId: template.id,
        parameterValues: parsed,
        toolOverrides: input.mcp.toolOverrides,
        auth: input.mcp.auth,
      },
      tx,
    );

    const tags: ResourceTagInput[] = [];
    if (collectionCreated) {
      tags.push(
        {
          resourceType: "collection" as const,
          resourceId: collectionRow.id,
          ...SYSTEM_RESOURCE_TAGS.mcpGenerated,
        },
        {
          resourceType: "collection" as const,
          resourceId: collectionRow.id,
          ...SYSTEM_RESOURCE_TAGS.dedicated,
        },
        ...(setup.resourceTags?.collection ?? []).map((tag) => ({
          resourceType: "collection" as const,
          resourceId: collectionRow.id,
          ...tag,
        })),
      );
    }
    if (sourceCreated && sourceRow) {
      tags.push(
        {
          resourceType: "crawl_source" as const,
          resourceId: sourceRow.id,
          ...SYSTEM_RESOURCE_TAGS.mcpGenerated,
        },
        ...(setup.resourceTags?.source ?? []).map((tag) => ({
          resourceType: "crawl_source" as const,
          resourceId: sourceRow.id,
          ...tag,
        })),
      );
    }
    tags.push(
      ...(setup.resourceTags?.mcpServer ?? []).map((tag) => ({
        resourceType: "mcp_server" as const,
        resourceId: mcpServer.id,
        ...tag,
      })),
    );
    await addResourceTags(tags, tx);

    return { collection: collectionRow, source: sourceRow, mcpServer };
  });

  // Reuse-without-source: nothing to crawl, just the bound server.
  if (!created.source) {
    return { ...created, source: null, run: null, runState: "not-applicable" };
  }

  if (input.runOnCreate === false) {
    return {
      ...created,
      source: sourcePublic(created.source),
      run: null,
      runState: "not-queued",
    };
  }

  const run = await enqueueRun(created.source.id);
  if (run) {
    return {
      ...created,
      source: sourcePublic(created.source),
      run,
      runState: "queued",
    };
  }

  const active = await latestActiveRunForSource(created.source.id);
  return {
    ...created,
    source: sourcePublic(created.source),
    run: active,
    runState: active ? "already-active" : "not-queued",
  };
}

export type TemplateSetupReadiness = {
  templateId: string;
  collection: { id: string; slug: string; name: string } | null;
  source: {
    id: string;
    url: string;
    paused: boolean;
    createdAt: Date;
  } | null;
  latestRun: {
    id: string;
    status: CrawlRunRow["status"];
    terminationReason: string | null;
    error: string | null;
    createdAt: Date;
    startedAt: Date | null;
    finishedAt: Date | null;
  } | null;
  indexedCount: number;
  state: "misconfigured" | "not_started" | "queued" | "running" | "failed" | "ready";
};

export async function loadTemplateSetupReadinessForServer(
  server: Pick<McpServerPublic, "templateId" | "parameterValues">,
): Promise<TemplateSetupReadiness | null> {
  if (!server.templateId) return null;
  const template = getMcpTemplate(server.templateId);
  const setup = template?.setup;
  if (!template || setup?.kind !== "collection_source") return null;

  const rawCollectionSlug = server.parameterValues?.[setup.collectionParam];
  const collectionSlug = typeof rawCollectionSlug === "string" ? rawCollectionSlug : null;
  if (!collectionSlug) {
    return {
      templateId: template.id,
      collection: null,
      source: null,
      latestRun: null,
      indexedCount: 0,
      state: "misconfigured",
    };
  }

  const [collectionRow] = await db
    .select({ id: collection.id, slug: collection.slug, name: collection.name })
    .from(collection)
    .where(eq(collection.slug, collectionSlug))
    .limit(1);
  if (!collectionRow) {
    return {
      templateId: template.id,
      collection: null,
      source: null,
      latestRun: null,
      indexedCount: 0,
      state: "misconfigured",
    };
  }

  const [sourceRow] = await db
    .select({
      id: crawlSource.id,
      url: crawlSource.url,
      paused: crawlSource.paused,
      createdAt: crawlSource.createdAt,
    })
    .from(collectionSource)
    .innerJoin(crawlSource, eq(crawlSource.id, collectionSource.crawlSourceId))
    .where(
      and(
        eq(collectionSource.collectionId, collectionRow.id),
        eq(crawlSource.crawlType, setup.requiredCrawlType),
      ),
    )
    .orderBy(desc(crawlSource.createdAt))
    .limit(1);

  if (!sourceRow) {
    return {
      templateId: template.id,
      collection: collectionRow,
      source: null,
      latestRun: null,
      indexedCount: 0,
      state: "misconfigured",
    };
  }

  const [latestRun] = await db
    .select({
      id: crawlRun.id,
      status: crawlRun.status,
      terminationReason: crawlRun.terminationReason,
      error: crawlRun.error,
      createdAt: crawlRun.createdAt,
      startedAt: crawlRun.startedAt,
      finishedAt: crawlRun.finishedAt,
    })
    .from(crawlRun)
    .where(eq(crawlRun.crawlSourceId, sourceRow.id))
    .orderBy(desc(crawlRun.createdAt))
    .limit(1);

  const [countRow] = await db
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(sourceDocument)
    .innerJoin(dataSource, eq(dataSource.id, sourceDocument.dataSourceId))
    .where(
      and(
        eq(dataSource.crawlSourceId, sourceRow.id),
        eq(sourceDocument.kind, setup.readiness.pageType),
      ),
    );
  const indexedCount = countRow?.count ?? 0;

  const state: TemplateSetupReadiness["state"] =
    indexedCount > 0
      ? "ready"
      : !latestRun
        ? "not_started"
        : latestRun.status === "queued"
          ? "queued"
          : latestRun.status === "running"
            ? "running"
            : latestRun.status === "failed" || latestRun.status === "cancelled"
              ? "failed"
              : "not_started";

  return {
    templateId: template.id,
    collection: collectionRow,
    source: sourceRow,
    latestRun: latestRun ?? null,
    indexedCount,
    state,
  };
}
