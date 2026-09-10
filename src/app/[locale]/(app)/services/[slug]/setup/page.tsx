import type { Metadata } from "next";
import { integrationEndpointAuthModes } from "@/lib/integrations/registry";
import { idJagTrustedIssuer } from "@/lib/auth/as/idjag";
import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";

import { authorize, authzFromSession } from "@/lib/auth/authz";
import { getServiceRuntimePolicyCommand } from "@/lib/commands/services";
import { listAllIntegrationConnections } from "@/lib/integrations/registry";
import { loadDefaultEmbeddingModel } from "@/lib/providers/embedding-models";
import { listCollectionsWithStats } from "@/lib/providers/collections";
import { listUploadedFilesForCollection } from "@/lib/files/uploaded-files";
import { collectionEmbeddingClearance } from "@/lib/confidentiality/checks";
import { loadServiceDocumentStats } from "@/lib/services/document-stats";
import { loadServiceOverview } from "@/lib/services/overview";
import { mapServicesByCollectionIds } from "@/lib/services/relations";
import {
  countTabularFiles,
  listServiceSources,
  loadServiceSourceStats,
} from "@/lib/services/source-stats";
import { listDisabledSourceTypes } from "@/lib/instance-settings/source-types";
import { loadServiceBySlug } from "@/lib/services/store";
import { listVocabulary } from "@/lib/tag-vocabulary";
import { recordedIndexingCost } from "@/lib/usage/ingest-estimate";
import { SetupBuilder, type SetupKnowledge } from "./setup-builder";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const [t, service] = await Promise.all([getTranslations("Services"), loadServiceBySlug(slug)]);
  return { title: `${service?.name ?? slug} – ${t("builder.setupMetaTitle")}` };
}

/**
 * /services/[slug]/setup — the resumable service builder. Everything the
 * operator does here lands as persisted state (the draft service, its
 * knowledge space, upload jobs, publication intent), so the page can always
 * be reloaded, left, and returned to — the current position is derived, not
 * session state. Once a channel exists the service page owns the journey.
 */
export default async function ServiceSetupPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { ability } = await authorize();
  if (!ability.can("update", "Service")) redirect("/");

  const overview = await loadServiceOverview(slug);
  if (!overview) notFound();
  if (overview.detail.channels.length > 0) redirect(`/services/${slug}`);

  const declaredIds = overview.detail.collections.map((c) => c.collectionId);
  const [
    defaultModel,
    integrationConnections,
    collectionsWithStats,
    documentStats,
    sourceStats,
    sources,
    servicesByCollection,
    tabularFileCount,
    disabledSourceTypes,
    indexingCost,
    approvedVocabulary,
    runtimePolicy,
  ] = await Promise.all([
    loadDefaultEmbeddingModel(),
    listAllIntegrationConnections(),
    listCollectionsWithStats(),
    loadServiceDocumentStats(declaredIds),
    loadServiceSourceStats(declaredIds),
    listServiceSources(declaredIds),
    mapServicesByCollectionIds(declaredIds),
    countTabularFiles(declaredIds),
    listDisabledSourceTypes(),
    recordedIndexingCost(declaredIds),
    listVocabulary({ status: "approved" }),
    getServiceRuntimePolicyCommand(await authzFromSession(), slug),
  ]);

  const knowledge: SetupKnowledge[] = await Promise.all(
    overview.detail.collections.map(async (c) => {
      const [files, clearance] = await Promise.all([
        listUploadedFilesForCollection(c.slug, { limit: 200 }),
        collectionEmbeddingClearance(c.collectionId),
      ]);
      return {
        collectionId: c.collectionId,
        slug: c.slug,
        name: c.name,
        contentDefault: c.contentDefault,
        modelName: clearance?.modelName ?? null,
        modelClearance: clearance?.clearance ?? null,
        serviceCount: servicesByCollection.get(c.collectionId)?.length ?? 1,
        files: files.map((f) => ({
          id: f.id,
          name: f.name,
          status: f.status,
          error: f.error,
          sensitivity: f.sensitivity,
        })),
      };
    }),
  );

  const attachedIds = new Set(overview.detail.collections.map((c) => c.collectionId));
  const attachable = collectionsWithStats
    .filter((c) => !attachedIds.has(c.id))
    .map((c) => ({ id: c.id, name: c.name }));
  const attachedById = new Map(
    overview.detail.collections.map((collection) => [collection.collectionId, collection]),
  );
  const serviceSources = sources.flatMap((source) => {
    const owner = attachedById.get(source.collectionId);
    return owner
      ? [
          {
            id: source.id,
            kind: source.kind,
            name: source.name,
            collectionSlug: owner.slug,
            collectionName: owner.name,
          },
        ]
      : [];
  });

  return (
    <SetupBuilder
      slug={overview.detail.slug}
      name={overview.detail.name}
      purpose={overview.detail.purpose}
      capabilities={overview.detail.capabilityScope}
      knowledge={knowledge}
      documentStats={documentStats}
      sourceCount={sourceStats.nonFileCount}
      tabularSignalCount={(sourceStats.byKind.dataset ?? 0) + tabularFileCount}
      sources={serviceSources}
      attachable={attachable}
      knowledgeTags={overview.detail.knowledgeTags}
      knowledgeTagOptions={approvedVocabulary.map((v) => ({ key: v.key, label: v.label }))}
      disabledSourceTypes={disabledSourceTypes}
      hasDefaultModel={defaultModel !== null}
      policyOverrides={runtimePolicy.overrides}
      indexingCost={indexingCost}
      integrations={integrationConnections
        .filter((entry) => entry.integration.serviceAdapter !== undefined)
        .map((entry) => ({
          key: entry.integration.key,
          vendorLabel: entry.integration.vendorLabel,
          hubHref: entry.integration.hubHref,
          connections: entry.connections,
          // Per-user SSO needs a vendor that brokers ID-JAG tokens AND a trusted
          // issuer configured on this deployment; without both the toggle is noise.
          perUserSsoAvailable:
            integrationEndpointAuthModes(entry.integration.key).includes("enterprise_oauth") &&
            idJagTrustedIssuer() !== null,
        }))}
      // Endpoints leave the operator journey: publishing mints a grant and a
      // channel, and the channel's runtime endpoint is derived — no mcp_server
      // row is created, so `manage McpServer` is no longer part of the gate.
      canPublish={ability.can("manage", "ApiKey")}
      setupState={overview.detail.setupState}
    />
  );
}
