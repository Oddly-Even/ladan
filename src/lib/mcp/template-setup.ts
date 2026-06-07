import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  collection,
  collectionSource,
  crawlRun,
  crawlSource,
  dataSource,
  sourceDocument,
} from "@/lib/db/schema";
import { canonicalizeSourceUrl } from "@/lib/crawler/canonical-url";
import { getMcpTemplate } from "@/lib/mcp/templates";
import { apply, exportLiveSpec, exportSpec, type LadanConfigSpec } from "@/lib/config-engine";
import { addResourceTags, SYSTEM_RESOURCE_TAGS } from "@/lib/resource-tags";
import type { ResourceTagInput } from "@/lib/resource-tags";
import type { AuthzContext } from "@/lib/auth/authz-context";
import { loadEmbeddingModel } from "@/lib/providers/embedding-models";
import { loadProviderCredential } from "@/lib/providers/credentials";
import { loadMcpServerBySlug } from "@/lib/mcp/mcp-servers";
import type { CollectionPublic } from "@/lib/providers/collections";
import type { McpServerAuthInput, McpServerPublic } from "@/lib/mcp/mcp-servers";
import type { CrawlRunRow, CrawlSourceRow } from "@/lib/providers/types";
import type { CollectionSourceTemplateSetup } from "@/lib/mcp/templates";
import type { McpToolOverrides } from "@/lib/mcp/tool-overrides";
import { expandSpec } from "@/lib/config-engine/modules";
import { getActive } from "@/lib/config-engine/versions/store";
import {
  MANAGED_RESOURCE_TYPES,
  type ManagedResourceType,
  type ModelRef,
  type ProviderRef,
} from "@/lib/config-engine/spec";
import { specKeyFor } from "@/lib/config-engine/spec-utils";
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

function sourcePublic(row: CrawlSourceRow): Omit<CrawlSourceRow, "httpAuthPassEncrypted"> {
  const { httpAuthPassEncrypted: _drop, ...rest } = row;
  return rest;
}

async function loadCollectionBySlug(slug: string): Promise<CollectionPublic | null> {
  const [row] = await db.select().from(collection).where(eq(collection.slug, slug)).limit(1);
  return row ?? null;
}

async function loadCrawlSourceByUrl(url: string): Promise<CrawlSourceRow | null> {
  const [row] = await db.select().from(crawlSource).where(eq(crawlSource.url, url)).limit(1);
  return row ?? null;
}

async function assertDedicatedCollection(
  collectionId: string,
  setup: CollectionSourceTemplateSetup,
): Promise<void> {
  const sourceTypes = await db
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
      and(eq(crawlRun.crawlSourceId, sourceId), sql`${crawlRun.status} IN ('queued', 'running')`),
    )
    .orderBy(desc(crawlRun.createdAt))
    .limit(1);
  return row ?? null;
}

async function loadBaseSpec(authz: AuthzContext): Promise<LadanConfigSpec> {
  return (await getActive()) ? await exportSpec(authz) : await exportLiveSpec(authz);
}

function mergeConfigSpec(base: LadanConfigSpec, patch: Partial<LadanConfigSpec>): LadanConfigSpec {
  const out = expandSpec(base) as LadanConfigSpec;
  const mutable = out as Record<ManagedResourceType, unknown[]>;
  out.modules = [];

  for (const type of MANAGED_RESOURCE_TYPES) {
    const existing = ((out[type] as unknown[]) ?? []) as Record<string, unknown>[];
    const byKey = new Map(existing.map((entry) => [specKeyFor(type, entry), entry]));
    for (const entry of ((patch[type] as unknown[]) ?? []) as Record<string, unknown>[]) {
      const key = specKeyFor(type, entry);
      byKey.set(key, { ...(byKey.get(key) ?? {}), ...entry });
    }
    mutable[type] = [...byKey.values()];
  }

  return out;
}

/** Resolve an embedding-model id to the spec entries and model ref it needs. */
async function embeddingModelSpec(embeddingModelId: string): Promise<{
  providerCredential: LadanConfigSpec["providerCredentials"][number];
  embeddingModel: LadanConfigSpec["embeddingModels"][number];
  ref: ModelRef;
}> {
  const model = await loadEmbeddingModel(embeddingModelId);
  if (!model) {
    throw new TemplateSetupError(
      "embedding_model_not_found",
      `embedding_model ${embeddingModelId} not found`,
    );
  }
  const cred = await loadProviderCredential(model.providerCredentialId);
  if (!cred) {
    throw new TemplateSetupError(
      "embedding_model_not_found",
      `provider credential ${model.providerCredentialId} not found`,
    );
  }
  const provider: ProviderRef = {
    kind: cred.kind as ProviderRef["kind"],
    label: cred.label,
  };
  return {
    providerCredential: {
      kind: provider.kind,
      label: cred.label,
      baseUrl: cred.baseUrl,
    },
    embeddingModel: {
      provider,
      name: model.name,
      modelName: model.modelName,
      dim: model.dim,
      chunkSize: model.chunkSize,
      chunkOverlap: model.chunkOverlap,
      passagePrefix: model.passagePrefix,
      queryPrefix: model.queryPrefix,
      pricingCurrency:
        model.pricingCurrency as LadanConfigSpec["embeddingModels"][number]["pricingCurrency"],
      inputPricePerMillion: model.inputPricePerMillion,
    },
    ref: { provider, modelName: model.modelName },
  };
}

/**
 * Provision a template-backed MCP server (plus, for `collection_source`
 * templates, a dedicated collection + source) by building a `LadanConfigSpec`
 * and running it through the config engine — the same create path the
 * management MCP tool and CLI use. The wizard-specific concerns the generic
 * engine doesn't own stay here: the dedicated-collection / source-type
 * validations, the `mcp_generated` / `dedicated` resource tags that drive UI
 * grouping, and the run/readiness result shape.
 */
export async function createTemplateBackedMcpSetup(
  authz: AuthzContext,
  input: CreateTemplateSetupInput,
): Promise<CreateTemplateSetupResult> {
  const template = getMcpTemplate(input.templateId);
  if (!template) {
    throw new TemplateSetupError("template_not_found", `unknown template: ${input.templateId}`);
  }

  // Parameter-form templates need no collection/source — just the server.
  if (!template.setup || template.setup.kind === "parameter_form") {
    await apply(
      authz,
      mergeConfigSpec(await loadBaseSpec(authz), {
        version: 1,
        mcpServers: [
          {
            kind: "template",
            slug: input.mcp.slug,
            name: input.mcp.name,
            templateId: input.templateId,
            parameterValues: input.parameterValues,
            toolOverrides: input.mcp.toolOverrides,
            auth: input.mcp.auth,
          },
        ],
      }),
    );
    const mcpServer = await loadMcpServerBySlug(input.mcp.slug);
    if (!mcpServer) throw new Error("mcp server not found after apply");
    return { collection: null, source: null, mcpServer, run: null, runState: "not-applicable" };
  }

  if (template.setup.kind !== "collection_source") {
    throw new TemplateSetupError("template_has_no_setup", `unsupported setup for ${template.id}`);
  }
  if (!input.collection) {
    throw new TemplateSetupError("collection_required", "collection setup required");
  }
  // A brand-new collection needs a first source to be useful; reusing an
  // existing (already-populated) collection does not.
  const wantsSource = Boolean(input.source?.url);
  if (input.collection.mode === "create" && !wantsSource) {
    throw new TemplateSetupError("source_required", "source setup required");
  }

  const setup = template.setup;
  const collectionSlug = input.collection.slug;
  const canonicalUrl = wantsSource ? await canonicalizeSourceUrl(input.source!.url) : null;

  // Validate before any write (the engine wouldn't enforce these wizard rules).
  let embeddingModel: Awaited<ReturnType<typeof embeddingModelSpec>> | undefined;
  if (input.collection.mode === "create") {
    embeddingModel = await embeddingModelSpec(input.collection.embeddingModelId);
  } else {
    const existing = await loadCollectionBySlug(collectionSlug);
    if (!existing) {
      throw new TemplateSetupError(
        "collection_not_found",
        `collection ${collectionSlug} not found`,
      );
    }
    await assertDedicatedCollection(existing.id, setup);
  }
  if (canonicalUrl) {
    const existingSource = await loadCrawlSourceByUrl(canonicalUrl);
    if (existingSource && existingSource.crawlType !== setup.requiredCrawlType) {
      throw new TemplateSetupError(
        "source_type_conflict",
        `A ${existingSource.crawlType} source already exists for this URL`,
      );
    }
  }

  // Build the desired-state spec and converge.
  const result = await apply(
    authz,
    mergeConfigSpec(await loadBaseSpec(authz), {
      version: 1,
      providerCredentials: embeddingModel ? [embeddingModel.providerCredential] : [],
      embeddingModels: embeddingModel ? [embeddingModel.embeddingModel] : [],
      collections:
        input.collection.mode === "create"
          ? [
              {
                slug: collectionSlug,
                name: input.collection.name,
                embeddingModel: embeddingModel!.ref,
              },
            ]
          : [],
      crawlSources: canonicalUrl
        ? [
            {
              url: canonicalUrl,
              crawlType: setup.requiredCrawlType,
              depth: setup.sourceDefaults.depth,
              crawlScope: setup.sourceDefaults.crawlScope,
              indexLinkedFiles: setup.sourceDefaults.indexLinkedFiles,
              excludeUrlPatterns: setup.sourceDefaults.excludeUrlPatterns ?? [],
              collections: [collectionSlug],
              subScopes: [],
              runOnCreate: input.runOnCreate !== false,
            },
          ]
        : [],
      mcpServers: [
        {
          kind: "template",
          slug: input.mcp.slug,
          name: input.mcp.name,
          templateId: input.templateId,
          parameterValues: { ...input.parameterValues, [setup.collectionParam]: collectionSlug },
          toolOverrides: input.mcp.toolOverrides,
          auth: input.mcp.auth,
        },
      ],
    }),
  );

  const wasCreated = (type: string, key: string) =>
    result.plan.actions.some((a) => a.type === type && a.key === key && a.action === "create");
  const collectionCreated = wasCreated("collections", collectionSlug);
  const sourceCreated = canonicalUrl ? wasCreated("crawlSources", canonicalUrl) : false;

  const collectionRow = await loadCollectionBySlug(collectionSlug);
  if (!collectionRow) throw new Error("collection not found after apply");
  const mcpServer = await loadMcpServerBySlug(input.mcp.slug);
  if (!mcpServer) throw new Error("mcp server not found after apply");
  const sourceRow = canonicalUrl ? await loadCrawlSourceByUrl(canonicalUrl) : null;

  // Resource tags the engine doesn't own. addResourceTags is onConflictDoNothing,
  // so re-applying is idempotent; the mcp_server's template tags are added by the
  // engine's provision step and any setup.mcpServer tags are re-asserted here.
  const tags: ResourceTagInput[] = [];
  if (collectionCreated) {
    tags.push(
      {
        resourceType: "collection",
        resourceId: collectionRow.id,
        ...SYSTEM_RESOURCE_TAGS.mcpGenerated,
      },
      {
        resourceType: "collection",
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
        resourceType: "crawl_source",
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
  await addResourceTags(tags, db);

  if (!sourceRow) {
    return {
      collection: collectionRow,
      source: null,
      mcpServer,
      run: null,
      runState: "not-applicable",
    };
  }

  // The engine enqueues a run only when it CREATES the source (runOnCreate in the
  // adapter's create path). Reconstruct the wizard's runState from the active run.
  const run = input.runOnCreate === false ? null : await latestActiveRunForSource(sourceRow.id);
  const runState: CreateTemplateSetupResult["runState"] =
    input.runOnCreate === false
      ? "not-queued"
      : run
        ? sourceCreated
          ? "queued"
          : "already-active"
        : "not-queued";

  return { collection: collectionRow, source: sourcePublic(sourceRow), mcpServer, run, runState };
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
