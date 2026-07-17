import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";

import { authorize } from "@/lib/auth/authz";
import { listConnections } from "@/lib/eneo/connection";
import { loadDefaultEmbeddingModel } from "@/lib/providers/embedding-models";
import { listCollectionsWithStats } from "@/lib/providers/collections";
import { listUploadedFilesForCollection } from "@/lib/files/uploaded-files";
import { collectionEmbeddingClearance } from "@/lib/confidentiality/checks";
import { loadServiceOverview } from "@/lib/services/overview";
import { listServiceSources, loadServiceSourceStats } from "@/lib/services/source-stats";
import { loadServiceBySlug } from "@/lib/services/store";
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
  const [defaultModel, eneoConnections, collectionsWithStats, sourceStats, sources] =
    await Promise.all([
      loadDefaultEmbeddingModel(),
      listConnections(),
      listCollectionsWithStats(),
      loadServiceSourceStats(declaredIds),
      listServiceSources(declaredIds),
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
        modelName: clearance?.modelName ?? null,
        modelClearance: clearance?.clearance ?? null,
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

  return (
    <SetupBuilder
      slug={overview.detail.slug}
      name={overview.detail.name}
      purpose={overview.detail.purpose}
      capabilities={overview.detail.capabilityScope}
      knowledge={knowledge}
      sourceCount={sourceStats.nonFileCount}
      sources={sources.map((s) => ({ id: s.id, kind: s.kind, name: s.name }))}
      attachable={attachable}
      hasDefaultModel={defaultModel !== null}
      eneoConnections={eneoConnections.map((c) => ({ id: c.id, label: c.label }))}
      canPublish={ability.can("manage", "ApiKey") && ability.can("manage", "McpServer")}
      setupState={overview.detail.setupState}
    />
  );
}
