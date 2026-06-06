import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { requireCan } from "@/lib/auth/authz";
import { listCompletionEndpoints } from "@/lib/completion-endpoints/store";
import { listCompletionModels } from "@/lib/providers/completion-models";
import { listMcpServers } from "@/lib/mcp/mcp-servers";
import { CompletionEndpointsClient } from "./_components/completion-endpoints-client";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("CompletionEndpoints");
  return { title: t("metaTitle") };
}

export default async function CompletionEndpointsPage() {
  await requireCan("manage", "CompletionEndpoint");
  const [endpoints, models, servers] = await Promise.all([
    listCompletionEndpoints(),
    listCompletionModels(),
    listMcpServers(),
  ]);

  return (
    <CompletionEndpointsClient
      endpoints={endpoints.map((e) => ({
        id: e.id,
        slug: e.slug,
        name: e.name,
        description: e.description,
        completionModelId: e.completionModelId,
        enabled: e.enabled,
        serverIds: e.serverIds,
        sessionTtlSeconds: e.sessionTtlSeconds,
        rateLimitPerIp: e.rateLimitPerIp,
        rateLimitWindowSeconds: e.rateLimitWindowSeconds,
        chatMaxPerSession: e.chatMaxPerSession,
        turnstileSitekey: e.turnstileSitekey,
        turnstileSecretPreview: e.turnstileSecretPreview,
        turnstileExpectedHostname: e.turnstileExpectedHostname,
      }))}
      models={models.map((m) => ({ id: m.id, name: m.name, modelName: m.modelName }))}
      servers={servers.map((s) => ({
        id: s.id,
        slug: s.slug,
        name: s.name,
        authMode: s.authMode,
      }))}
    />
  );
}
