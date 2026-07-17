import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { requireCan } from "@/lib/auth/authz";
import { listCompletionEndpoints } from "@/lib/completion-endpoints/store";
import { mapServicesByGrantIds } from "@/lib/services/relations";
import { turnstileConfig } from "@/lib/completion-endpoints/turnstile";
import { listCompletionModels } from "@/lib/providers/completion-models";
import { listTranscriptionModels } from "@/lib/providers/transcription-models";
import { listCollections } from "@/lib/providers/collections";
import { CompletionEndpointsClient } from "./_components/completion-endpoints-client";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("CompletionEndpoints");
  return { title: t("metaTitle") };
}

export default async function CompletionEndpointsPage() {
  await requireCan("manage", "CompletionEndpoint");
  const [endpoints, models, transcriptionModels, collections] = await Promise.all([
    listCompletionEndpoints(),
    listCompletionModels(),
    listTranscriptionModels(),
    listCollections(),
  ]);
  // Which endpoints are service channels (via their owning grant) — drives the
  // owner chip, the locked knowledge scope, and the hidden delete.
  const serviceByGrant = await mapServicesByGrantIds(endpoints.map((e) => e.grantId));

  return (
    <CompletionEndpointsClient
      endpoints={endpoints.map((e) => ({
        id: e.id,
        slug: e.slug,
        name: e.name,
        description: e.description,
        completionModelId: e.completionModelId,
        toolCompletionModelId: e.toolCompletionModelId,
        transcriptionModelId: e.transcriptionModelId,
        enabled: e.enabled,
        collectionIds: e.collectionIds,
        capabilities: e.capabilities,
        sessionTtlSeconds: e.sessionTtlSeconds,
        rateLimitPerIp: e.rateLimitPerIp,
        rateLimitWindowSeconds: e.rateLimitWindowSeconds,
        chatMaxPerSession: e.chatMaxPerSession,
        turnstileEnabled: e.turnstileEnabled,
        grantId: e.grantId,
        service: (() => {
          const owner = serviceByGrant.get(e.grantId);
          return owner
            ? { id: owner.id, slug: owner.slug, name: owner.name, archived: owner.archived }
            : null;
        })(),
      }))}
      turnstileAvailable={turnstileConfig() != null}
      models={models.map((m) => ({ id: m.id, name: m.name, modelName: m.modelName }))}
      transcriptionModels={transcriptionModels.map((m) => ({
        id: m.id,
        name: m.name,
        modelName: m.modelName,
      }))}
      collections={collections.map((c) => ({ id: c.id, slug: c.slug, name: c.name }))}
    />
  );
}
