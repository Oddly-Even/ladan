import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";

import { listCollections } from "@/lib/providers/collections";
import { listEmbeddingModels } from "@/lib/providers/embedding-models";
import { listCompletionModels } from "@/lib/providers/completion-models";
import { listToolsForMcpServer, loadMcpServerBySlug } from "@/lib/mcp/mcp-servers";
import { getMcpTemplate } from "@/lib/mcp/templates";
import { loadConfig } from "@/lib/config";
import { mcpServerUsageSummary } from "@/lib/usage/summary";
import { UsageSummarySection } from "@/app/[locale]/(app)/_components/usage-summary-section";
import { PageHeader } from "@/components/ui/page-header";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { McpServerToolsPanel } from "../mcp-server-tools-panel";
import { McpServerActions } from "../mcp-server-actions";
import { BearerRevealBanner } from "./_components/bearer-reveal-banner";
import { AddSearchToolButton } from "./_components/search-tool-dialog";
import { TemplateConfigPanel } from "./_components/template-config-panel";
import { PlaygroundSessionBar } from "./_components/playground-session-bar";
import { PlaygroundFilesPanel } from "./_components/playground-files-panel";
import { TestToolButton } from "@/app/[locale]/(app)/_components/test-tool-button";
import { PlaygroundSessionProvider } from "@/app/[locale]/(app)/_components/playground-session-context";
import { isSessionScopedToolKind } from "@/lib/mcp/tools/playground-config";
// Side-effect: register templates so getMcpTemplate resolves them.
import "@/mcp-templates";

export const dynamic = "force-dynamic";

export default async function McpServerDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const t = await getTranslations("McpServers.detail");
  const tList = await getTranslations("McpServers.list");
  const tCard = await getTranslations("McpServers.card");

  const server = await loadMcpServerBySlug(slug);
  if (!server) notFound();

  const [collectionRows, models, completionModelRows, usage] = await Promise.all([
    listCollections(),
    listEmbeddingModels(),
    listCompletionModels(),
    mcpServerUsageSummary(server.id),
  ]);

  const baseUrl = loadConfig().PUBLIC_BASE_URL.replace(/\/+$/, "");
  const endpoint = `${baseUrl}/mcp/${server.slug}`;

  const modelById = new Map(models.map((m) => [m.id, m]));
  const collections = collectionRows.map((c) => {
    const m = modelById.get(c.embeddingModelId);
    return {
      id: c.id,
      slug: c.slug,
      name: c.name,
      embeddingModelId: c.embeddingModelId,
      modelName: m?.modelName ?? tList("unknownModel"),
      dim: m?.dim ?? 0,
    };
  });

  const embeddingModelOptions = models.map((m) => ({
    id: m.id,
    name: m.name,
    modelName: m.modelName,
    dim: m.dim,
    providerCredentialId: m.providerCredentialId,
  }));
  const completionModelOptions = completionModelRows.map((m) => ({
    id: m.id,
    name: m.name,
    modelName: m.modelName,
    providerCredentialId: m.providerCredentialId,
  }));

  const isTemplateBacked = server.templateId !== null;
  const template = server.templateId ? getMcpTemplate(server.templateId) : null;

  // Tool surface preview for template-backed servers: call `materialize`
  // with the raw parameter values (slugs, not ids — pure function; display
  // info only, the actual materialization at /mcp/{slug} resolves to ids).
  // Keep `kind` + `description` so the per-tool Test button can hand the
  // dialog enough context to render its header.
  const previewTools = template
    ? template.materialize(server.parameterValues ?? {}).map((t) => ({
        name: t.name ?? t.kind,
        kind: t.kind,
        description: t.description ?? null,
      }))
    : [];

  // Legacy/freeform path: load tool rows for the existing panel.
  const legacyTools = isTemplateBacked ? [] : await listToolsForMcpServer(server.id);

  return (
    <div>
      <PageHeader
        backHref="/mcp-servers"
        backLabel={t("backLabel")}
        title={server.name}
        subtitle={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[12px]">
            <span>{server.slug}</span>
            {server.templateId ? (
              <>
                <span aria-hidden>·</span>
                <Badge variant="soft" className="font-mono">
                  {t("templateLabel", { templateId: server.templateId })}
                </Badge>
              </>
            ) : null}
            <span aria-hidden>·</span>
            {server.authMode === "oauth" ? (
              <Badge variant="outline" className="font-mono">
                oauth
              </Badge>
            ) : (
              <Badge variant="outline" className="font-mono">
                {tCard("tokenLabel", { token: server.mcpTokenPreview ?? "" })}
              </Badge>
            )}
            <span aria-hidden>·</span>
            <span className="truncate">{endpoint}</span>
          </span>
        }
        action={
          <McpServerActions
            slug={server.slug}
            name={server.name}
            toolCount={isTemplateBacked ? previewTools.length : legacyTools.length}
            authMode={server.authMode}
            requiredScopes={server.requiredScopes}
          />
        }
      />

      <BearerRevealBanner slug={server.slug} endpoint={endpoint} />

      {isTemplateBacked ? (
        template ? (
          <PlaygroundSessionProvider>
            <div className="grid gap-8">
              {previewTools.some((t) => isSessionScopedToolKind(t.kind)) ? (
                <>
                  <PlaygroundSessionBar />
                  <PlaygroundFilesPanel serverSlug={server.slug} />
                </>
              ) : null}
              <TemplateConfigPanel
                serverSlug={server.slug}
                template={{
                  id: template.id,
                  name: template.name,
                  description: template.description,
                  parameters: template.parameters,
                }}
                parameterValues={server.parameterValues ?? {}}
                collections={collections}
                embeddingModels={embeddingModelOptions}
                completionModels={completionModelOptions}
              />
              <section className="grid gap-3">
                <h2 className="text-base font-medium tracking-[-0.01em]">
                  {t("toolSurfaceTitle")}
                </h2>
                <p className="text-muted-foreground text-[11px]">
                  {t.rich("toolSurfaceHint", {
                    templateId: template.id,
                    code: (chunks) => <code className="font-mono">{chunks}</code>,
                  })}
                </p>
                {previewTools.length === 0 ? (
                  <span className="text-muted-foreground text-[12px] italic">{t("noTools")}</span>
                ) : (
                  <ul className="grid gap-2">
                    {previewTools.map((tool) => (
                      <li
                        key={tool.name}
                        className="border-border bg-surface-1 flex items-center justify-between gap-3 rounded-md border px-3 py-2"
                      >
                        <div className="flex min-w-0 flex-col gap-0.5">
                          <span className="truncate font-mono text-[12px]">{tool.name}</span>
                          <span className="text-muted-foreground truncate font-mono text-[10px]">
                            {tool.kind}
                          </span>
                        </div>
                        <TestToolButton
                          serverSlug={server.slug}
                          toolName={tool.name}
                          toolKind={tool.kind}
                          description={tool.description}
                        />
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          </PlaygroundSessionProvider>
        ) : (
          <Card className="text-destructive px-4 py-8 text-center text-[12px]">
            {t.rich("templateMissing", {
              templateId: server.templateId ?? "",
              code: (chunks) => <code className="font-mono">{chunks}</code>,
            })}
          </Card>
        )
      ) : (
        <section className="grid gap-3">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-medium tracking-[-0.01em]">
              {t("toolsHeading", { count: legacyTools.length })}
            </h2>
            <AddSearchToolButton serverSlug={server.slug} collections={collections} />
          </div>
          <McpServerToolsPanel
            serverSlug={server.slug}
            tools={legacyTools.map((t) => ({
              id: t.id,
              toolKind: t.toolKind,
              toolName: t.toolName,
              description: t.description,
              config: t.config,
            }))}
            collections={collections}
          />
        </section>
      )}

      <div className="mt-8">
        <UsageSummarySection summary={usage} />
      </div>
    </div>
  );
}
