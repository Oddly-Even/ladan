import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";

import { requireCan } from "@/lib/auth/authz";
import { listAllDataSources } from "@/lib/data-sources/data-sources";
import { listCollections } from "@/lib/providers/collections";
import { listApiKeys } from "@/lib/auth/api-keys";
import { findBindingsForGrants } from "@/lib/grants/target-bindings";
import { listCompletionEndpoints } from "@/lib/completion-endpoints/store";
import { listConnections as listOpenWebUiConnections } from "@/lib/openwebui/connection";
import { listConnections as listEneoConnections } from "@/lib/eneo/connection";
import { listTopLevelTopics } from "@/lib/topics/queries";
import { PageHeader } from "@/components/ui/page-header";
import { FlowBoard, type FlowData } from "./flow-board";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Pipeline");
  return { title: t("metaTitle") };
}

/**
 * Flöde — the deployment rendered along the domain pipeline in four fixed
 * lanes: Källor | Kunskapsytor | Leveranser | Verktyg. Selecting any card dims
 * everything not connected to it (transitively, both directions), which makes
 * "why does the citizen chat answer wrong" a visible path instead of a joins
 * exercise. A lens over the plane pages, not a replacement for them.
 */
export default async function PipelinePage() {
  await requireCan("manage", "ApiKey");
  const [t, locale] = await Promise.all([getTranslations("Pipeline"), getLocale()]);

  const [sources, collections, grants, chatEndpoints, owuiConnections, eneoConnections] =
    await Promise.all([
      listAllDataSources(),
      listCollections(),
      listApiKeys(),
      listCompletionEndpoints(),
      listOpenWebUiConnections(),
      listEneoConnections(),
    ]);
  // The topic altitude: on selection the sources lane shows the connected
  // spaces' mined topics instead of unbounded source cards.
  const topics = await listTopLevelTopics(collections.map((c) => c.id));
  const activeGrants = grants.filter((g) => g.revokedAt === null);
  const bindings = await findBindingsForGrants(activeGrants.map((g) => g.id));
  const bindingByGrant = new Map(bindings.map((b) => [b.apiKeyId, b]));
  // A chat grant's tool is the completion endpoint that owns it.
  const chatEndpointByGrant = new Map(
    chatEndpoints.flatMap((e) => (e.grantId ? [[e.grantId, e] as const] : [])),
  );

  const data: FlowData = {
    sources: sources.map((s) => ({
      id: s.id,
      name: s.name,
      kind: s.kind,
      collectionId: s.collectionId,
      attention: s.failedDocumentCount > 0,
    })),
    // Every space, including externally managed (Eneo-provisioned) ones —
    // their sources and deliveries render in the other lanes, so hiding the
    // space itself would break the selection trace.
    spaces: collections
      .map((c) => ({ id: c.id, slug: c.slug, name: c.name }))
      .sort((a, b) => a.name.localeCompare(b.name, "sv")),
    deliveries: activeGrants.map((g) => {
      const binding = bindingByGrant.get(g.id);
      const chat = chatEndpointByGrant.get(g.id);
      return {
        id: g.id,
        name: g.name,
        // [] ⇒ unrestricted ceiling (reaches every space).
        spaceIds: g.collectionIds,
        toolKey: binding ? `conn:${binding.connectionId}` : chat ? `chat:${chat.id}` : null,
      };
    }),
    tools: [
      ...owuiConnections.map((c) => ({
        key: `conn:${c.id}`,
        vendor: "OpenWebUI",
        label: c.label,
      })),
      ...eneoConnections.map((c) => ({ key: `conn:${c.id}`, vendor: "Eneo", label: c.label })),
      ...chatEndpoints.map((e) => ({ key: `chat:${e.id}`, vendor: t("chatTool"), label: e.name })),
    ],
    topics: topics.map((topic) => ({
      id: topic.id,
      spaceId: topic.collectionId,
      label: locale === "en" ? topic.labelEn : topic.labelSv,
      docCount: topic.docCount,
    })),
  };

  return (
    <div className="grid gap-6">
      <PageHeader title={t("title")} subtitle={t("subtitle")} />
      <FlowBoard data={data} />
    </div>
  );
}
