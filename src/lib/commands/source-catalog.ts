/**
 * Source-catalog install commands — shared controller for the /open-data
 * surface (`installCatalogSourceAction`) and the `install_catalog_source`
 * management op. One command covers all three install kinds; each branch
 * lands on the EXISTING ingestion primitive (crawl source, dataset source)
 * with the entry's verified config — the catalog never grows machinery.
 *
 * Provenance: catalog feed/crawl installs stamp a `catalog:<entryId>` system
 * tag on the crawl source (the /open-data installed-list discriminator);
 * e-service installs stamp the existing `open_eplatform` key; datasets need
 * no tag (`kind="dataset"` + `config.catalogEntryId`). Auto-minted provider
 * spaces are tagged `catalog`.
 */
import { withAudit } from "@/lib/audit/audited";
import type { AuthzContext } from "@/lib/auth/authz-context";
import { assertSourceTypeEnabled } from "@/lib/instance-settings/source-types";
import { ensurePairedKnowledgeEndpoint } from "@/lib/mcp/provisioning";
import { updateMcpServerParameters } from "@/lib/mcp/mcp-servers";
import { createCollectionWithPairedMcp, loadCollectionBySlug } from "@/lib/providers/collections";
import { addResourceTags } from "@/lib/resource-tags";
import { slugify } from "@/lib/text/slug";
import { SOURCE_CATALOG, type CatalogEntry } from "@/lib/source-catalog";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import { dataportalBaseUrl, datasetMetadataUrl } from "@/lib/dcat/registry/client";
import {
  createDatasetSourceForCollection,
  loadDatasetSourceForEdit,
  updateDatasetSourceConfig,
  type DatasetSourceEditData,
} from "@/lib/data-sources/data-sources";
import {
  buildDatasetProviderConfig,
  datasetParamsSummary,
} from "@/lib/source-catalog/providers/config";
import { enqueueRun } from "@/lib/sources/crawl-runs";
import { enqueueDatasetPull } from "@/lib/queue/file-ingest-queue";
import type { InstallCatalogSource } from "@/lib/schemas/source-catalog";
import type { UpdateDatasetSource } from "@/lib/schemas/data-source";
import { actorFields } from "./audit";

export type InstallCatalogSourceResult = {
  kind: InstallCatalogSource["kind"];
  sourceId: string;
  collectionSlug: string;
  /** Display name of the target knowledge space — the install dialog's completion step names it. */
  collectionName: string;
  /** Operator-facing label for the installed source (for status/progress rows). */
  title: string;
  /** True when the target knowledge space was auto-created by this install. */
  minted: boolean;
};

/**
 * Find-or-create the install's target knowledge space. When the operator
 * picked an existing space it must exist; the auto path mints the
 * per-provider space (with the deployment-default embedding model and its
 * paired knowledge endpoint, like every operator-created space) and tags it
 * `catalog` so the collections list can badge it.
 */
async function resolveTargetCollection(
  authz: AuthzContext,
  input: { pickedSlug?: string; mintSlug: string; mintName: string; provider: string },
): Promise<{ slug: string; name: string; minted: boolean }> {
  if (input.pickedSlug) {
    const existing = await loadCollectionBySlug(input.pickedSlug);
    if (!existing) throw new Error(`collection ${input.pickedSlug} not found`);
    return { slug: existing.slug, name: existing.name, minted: false };
  }
  const existing = await loadCollectionBySlug(input.mintSlug);
  if (existing) return { slug: existing.slug, name: existing.name, minted: false };

  authz.require("create", "Collection");
  await withAudit(
    {
      action: "admin.collection.create",
      ...actorFields(authz),
      targetType: "collection",
      params: { subtype: "catalog-mint", slug: input.mintSlug, provider: input.provider },
    },
    async () => {
      const { collection } = await createCollectionWithPairedMcp({
        slug: input.mintSlug,
        name: input.mintName,
      });
      await addResourceTags([
        {
          resourceType: "collection",
          resourceId: collection.id,
          key: "catalog",
          label: "Källkatalog",
          kind: "system",
        },
      ]);
      return collection;
    },
  );
  return { slug: input.mintSlug, name: input.mintName, minted: true };
}

function entryById(entryId: string): CatalogEntry {
  const entry = SOURCE_CATALOG.find((e) => e.id === entryId);
  if (!entry) throw new Error(`unknown catalog entry: ${entryId}`);
  return entry;
}

/**
 * Load a dataset source's current selection for the /open-data "Redigera"
 * pre-fill. Read-only — backs the edit dialog so it opens populated.
 */
export async function loadDatasetSourceForEditCommand(
  authz: AuthzContext,
  id: string,
): Promise<DatasetSourceEditData | null> {
  authz.require("read", "Source");
  return loadDatasetSourceForEdit(id);
}

/**
 * Update an installed dataset source's selection + cadence (the edit half of
 * the catalog flow). Rebuilds the provider config through the same validator
 * the install uses, keeps the original provider + catalog provenance, and
 * re-pulls so the new selection lands. The provider itself is immutable.
 */
export async function updateDatasetSourceConfigCommand(
  authz: AuthzContext,
  input: UpdateDatasetSource,
): Promise<{ sourceId: string; collectionSlug: string }> {
  authz.require("update", "Source");
  const existing = await loadDatasetSourceForEdit(input.id);
  if (!existing) throw new Error(`dataset source ${input.id} not found`);
  if (existing.provider !== input.provider) {
    throw new Error("a dataset source's provider cannot be changed");
  }
  const config = buildDatasetProviderConfig(input.provider, {
    ...input,
    catalogEntryId: existing.catalogEntryId ?? undefined,
  });
  await withAudit(
    {
      action: "admin.data_source.update",
      ...actorFields(authz),
      targetType: "data_source",
      targetId: input.id,
      params: { subtype: "catalog-edit", provider: input.provider, ...datasetParamsSummary(input) },
    },
    async () => {
      const updated = await updateDatasetSourceConfig(input.id, { name: input.name, config });
      if (!updated) throw new Error(`dataset source ${input.id} not found`);
      // Re-pull right away so the new selection reflects without waiting a sweep.
      await enqueueDatasetPull(input.id);
      return updated;
    },
  );
  return { sourceId: input.id, collectionSlug: existing.collectionSlug };
}

export async function installCatalogSourceCommand(
  authz: AuthzContext,
  input: InstallCatalogSource,
): Promise<InstallCatalogSourceResult> {
  authz.require("update", "Source");
  // Every catalog install originates on the Öppna data surface — one gate.
  await assertSourceTypeEnabled("open-data");

  if (input.kind === "entry") {
    const entry = entryById(input.entryId!);
    if (entry.kind !== "feed" && entry.kind !== "crawl") {
      throw new Error(`catalog entry ${entry.id} is not a feed/crawl preset`);
    }
    const target = await resolveTargetCollection(authz, {
      pickedSlug: input.collectionSlug,
      mintSlug: slugify(entry.provider, "catalog"),
      mintName: entry.provider,
      provider: entry.provider,
    });
    const sourceId = await withAudit(
      {
        action: "admin.crawl_source.create",
        ...actorFields(authz),
        targetType: "crawl_source",
        resolveTargetId: (id) => id,
        params: { subtype: "catalog-install", entryId: entry.id, collectionSlug: target.slug },
      },
      async () => {
        const { source } =
          entry.kind === "feed"
            ? await createCrawlSourceForCollection(target.slug, {
                url: entry.feedUrl,
                crawlType: "feed",
                name: entry.label,
                depth: 0,
                crawlScope: "depth_limited",
                indexLinkedFiles: true,
                authorityTier: entry.authority,
              })
            : await createCrawlSourceForCollection(target.slug, {
                url: entry.seedUrl,
                crawlType: entry.crawlType,
                name: entry.label,
                depth: entry.depth,
                crawlScope: entry.crawlScope,
                authorityTier: entry.authority,
              });
        // Tag on the dedup-reuse path too: a manual source matching the
        // entry's URL IS that catalog source — it becomes catalog-recognized.
        await addResourceTags([
          {
            resourceType: "crawl_source",
            resourceId: source.id,
            key: `catalog:${entry.id}`,
            label: entry.label,
            kind: "system",
          },
        ]);
        if (input.runNow && !source.paused) {
          await enqueueRun(source.id);
        }
        return source.id;
      },
    );
    return {
      kind: input.kind,
      sourceId,
      collectionSlug: target.slug,
      collectionName: target.name,
      title: entry.label,
      minted: target.minted,
    };
  }

  if (input.kind === "dataset") {
    const entry = entryById(input.entryId!);
    if (entry.kind !== "dataset") {
      throw new Error(`catalog entry ${entry.id} is not a dataset entry`);
    }
    const target = await resolveTargetCollection(authz, {
      pickedSlug: input.collectionSlug,
      mintSlug: slugify(entry.provider, "catalog"),
      mintName: entry.provider,
      provider: entry.provider,
    });
    // Tabular files never appear in text search — make sure the target
    // space's paired knowledge endpoint exposes the dataset tools
    // (list/inspect/query/assert_dataset), or the freshly installed data
    // would be unreachable over MCP out of the box. Re-pairs on demand;
    // no-op (and no audit row) when the flag is already on.
    const col = await loadCollectionBySlug(target.slug);
    if (!col) throw new Error(`collection ${target.slug} not found`);
    const paired = await ensurePairedKnowledgeEndpoint(col);
    if (paired.parameterValues.enable_tabular !== true) {
      await withAudit(
        {
          action: "admin.mcp_server.update",
          ...actorFields(authz),
          targetType: "mcp_server",
          targetId: paired.id,
          params: { subtype: "catalog-install", slug: paired.slug, set: { enable_tabular: true } },
        },
        async () => {
          await updateMcpServerParameters(paired.slug, {
            ...paired.parameterValues,
            enable_tabular: true,
          });
        },
      );
    }
    const config = buildDatasetProviderConfig(entry.providerId, {
      ...input,
      catalogEntryId: entry.id,
    });
    const sourceId = await withAudit(
      {
        action: "admin.data_source.create",
        ...actorFields(authz),
        targetType: "data_source",
        resolveTargetId: (id) => id,
        params: {
          subtype: "catalog-install",
          entryId: entry.id,
          collectionSlug: target.slug,
          provider: entry.providerId,
          ...datasetParamsSummary(input),
        },
      },
      async () => {
        const source = await createDatasetSourceForCollection(target.slug, {
          name: input.name!,
          config,
          authorityTier: entry.authority,
        });
        // First pull right away — the sweep would also catch it within a minute.
        await enqueueDatasetPull(source.id);
        return source.id;
      },
    );
    return {
      kind: input.kind,
      sourceId,
      collectionSlug: target.slug,
      collectionName: target.name,
      title: input.name!,
      minted: target.minted,
    };
  }

  if (input.kind === "dataportal") {
    // One dataset from Sveriges dataportal: the EntryStore per-entry metadata
    // export is a valid single-dataset DCAT snapshot, so the existing dcat
    // consumer harvests it unchanged. URL derived here — never client-supplied.
    const url = datasetMetadataUrl(dataportalBaseUrl(), input.contextId!, input.dataportalEntryId!);
    const target = await resolveTargetCollection(authz, {
      pickedSlug: input.collectionSlug,
      mintSlug: slugify(input.publisherName!, "dataportal"),
      mintName: input.publisherName!,
      provider: "Sveriges dataportal",
    });
    const sourceId = await withAudit(
      {
        action: "admin.crawl_source.create",
        ...actorFields(authz),
        targetType: "crawl_source",
        resolveTargetId: (id) => id,
        params: {
          subtype: "catalog-install",
          entry: "dataportal",
          contextId: input.contextId!,
          entryId: input.dataportalEntryId!,
          collectionSlug: target.slug,
        },
      },
      async () => {
        const { source } = await createCrawlSourceForCollection(target.slug, {
          url,
          crawlType: "dcat",
          name: input.name!,
          depth: 0,
          crawlScope: "depth_limited",
          indexLinkedFiles: true,
          indexLinkedDatasets: true,
        });
        await addResourceTags([
          {
            resourceType: "crawl_source",
            resourceId: source.id,
            key: "catalog:dataportal",
            label: input.name!,
            kind: "system",
          },
        ]);
        if (input.runNow && !source.paused) {
          await enqueueRun(source.id);
        }
        return source.id;
      },
    );
    return {
      kind: input.kind,
      sourceId,
      collectionSlug: target.slug,
      collectionName: target.name,
      title: input.name!,
      minted: target.minted,
    };
  }

  // eservice — an Open ePlatform portal from the municipality registry.
  const name = input.name!;
  const target = await resolveTargetCollection(authz, {
    pickedSlug: input.collectionSlug,
    mintSlug: slugify(`e-tjanster-${name}`, "e-tjanster"),
    mintName: `E-tjänster ${name}`,
    provider: "Open ePlatform",
  });
  const sourceId = await withAudit(
    {
      action: "admin.crawl_source.create",
      ...actorFields(authz),
      targetType: "crawl_source",
      resolveTargetId: (id) => id,
      params: { subtype: "catalog-install", entry: "open-eplatform", collectionSlug: target.slug },
    },
    async () => {
      const { source } = await createCrawlSourceForCollection(target.slug, {
        url: input.url!,
        crawlType: "open_eplatform",
        name: `E-tjänster ${name}`,
        depth: 0,
        crawlScope: "depth_limited",
      });
      await addResourceTags([
        {
          resourceType: "crawl_source",
          resourceId: source.id,
          key: "open_eplatform",
          label: "Open ePlatform",
          kind: "system",
        },
      ]);
      if (input.runNow && !source.paused) {
        await enqueueRun(source.id);
      }
      return source.id;
    },
  );
  return {
    kind: input.kind,
    sourceId,
    collectionSlug: target.slug,
    collectionName: target.name,
    title: `E-tjänster ${name}`,
    minted: target.minted,
  };
}
