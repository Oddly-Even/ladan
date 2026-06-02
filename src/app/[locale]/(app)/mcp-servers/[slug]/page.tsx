import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";

import { requireCan } from "@/lib/auth/authz";
import { listCollections } from "@/lib/providers/collections";
import { listEmbeddingModels } from "@/lib/providers/embedding-models";
import { listCompletionModels } from "@/lib/providers/completion-models";
import {
  listMcpServers,
  listToolNamesForMcpServer,
  listToolsForMcpServer,
  loadMcpServerBySlug,
} from "@/lib/mcp/mcp-servers";
import { getMcpTemplate } from "@/lib/mcp/templates";
import { listResourceTagsById } from "@/lib/resource-tags";
import { loadConfig } from "@/lib/config";
import { mcpServerUsageSummary } from "@/lib/usage/summary";
import { UsageSummarySection } from "@/app/[locale]/(app)/_components/usage-summary-section";
import { ResourceTagBadges } from "@/app/[locale]/(app)/_components/resource-tag-badges";
import { PageHeader } from "@/components/ui/page-header";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { McpServerToolsPanel } from "../mcp-server-tools-panel";
import { McpServerActions } from "../mcp-server-actions";
import { listApiKeysForMcpServer } from "@/lib/auth/api-keys";
import { KeysWithAccessPanel } from "./_components/keys-with-access-panel";
import { AddSearchToolButton } from "./_components/search-tool-dialog";
import { TemplateConfigPanel } from "./_components/template-config-panel";
import { PlaygroundSessionBar } from "./_components/playground-session-bar";
import { PlaygroundFilesPanel } from "./_components/playground-files-panel";
import { PlaygroundStagingPanel } from "./_components/playground-staging-panel";
import { AuthModeBadge } from "../auth-mode-badge";
import { UnifiedBadge } from "../unified-badge";
import { TestToolButton } from "@/app/[locale]/(app)/_components/test-tool-button";
import { PlaygroundSessionProvider } from "@/app/[locale]/(app)/_components/playground-session-context";
import { isSessionScopedToolKind } from "@/lib/mcp/tools/playground-config";
import { TOOL_KIND_METADATA, toolKindAcceptsUrlInput } from "@/lib/mcp/tools/tool-metadata";
import { descriptionOverrideFor } from "@/lib/mcp/tool-overrides";
import { resolveToolDescriptionOverridePolicy, toolNameForTemplateTool } from "@/lib/mcp/templates";
import { ToolSpecDisclosure } from "./_components/tool-spec-disclosure";
import { TemplateToolDescriptionActions } from "./_components/template-tool-description-actions";
import { loadTemplateSetupReadinessForServer } from "@/lib/mcp/template-setup";
import { TemplateSetupReadinessPanel } from "./_components/template-setup-readiness-panel";
import { UnifiedConfigPanel, type UnifiedMemberView } from "./_components/unified-config-panel";
// Side-effect: register templates so getMcpTemplate resolves them.
import "@/mcp-templates";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("McpServers.detail");
  return { title: t("metaTitle") };
}

export default async function McpServerDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  await requireCan("manage", "McpServer");
  const { slug } = await params;
  const t = await getTranslations("McpServers.detail");
  const tList = await getTranslations("McpServers.list");

  const server = await loadMcpServerBySlug(slug);
  if (!server) notFound();

  const [collectionRows, models, completionModelRows, usage, keysWithAccess, tags] =
    await Promise.all([
      listCollections(),
      listEmbeddingModels(),
      listCompletionModels(),
      mcpServerUsageSummary(server.id),
      server.authMode === "api_key" ? listApiKeysForMcpServer(server.id) : Promise.resolve([]),
      listResourceTagsById("mcp_server", server.id),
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
      modelName: m?.name ?? tList("unknownModel"),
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

  const isUnified = server.members != null;
  const isTemplateBacked = !isUnified && server.templateId !== null;
  const template = server.templateId ? getMcpTemplate(server.templateId) : null;

  // Unified server: resolve member display info + candidates for the editor.
  let unifiedData: {
    members: UnifiedMemberView[];
    candidates: Array<{
      id: string;
      slug: string;
      name: string;
      authMode: "api_key" | "oauth" | "none";
      toolNames: string[];
    }>;
    toolNames: string[];
  } | null = null;
  if (isUnified) {
    const allServers = await listMcpServers();
    const nonUnified = allServers.filter((s) => s.members == null);
    const toolNamesByServer = new Map<string, string[]>();
    await Promise.all(
      nonUnified.map(async (s) => {
        toolNamesByServer.set(s.id, await listToolNamesForMcpServer(s));
      }),
    );
    const byId = new Map(allServers.map((s) => [s.id, s]));
    const memberViews: UnifiedMemberView[] = (server.members ?? []).map((m) => {
      const ms = byId.get(m.serverId);
      return {
        serverId: m.serverId,
        prefix: m.prefix,
        name: ms?.name ?? m.serverId,
        slug: ms?.slug ?? "",
        authMode: ms?.authMode ?? "none",
        toolNames: toolNamesByServer.get(m.serverId) ?? [],
        missing: !ms || ms.members != null,
      };
    });
    const candidates = nonUnified.map((s) => ({
      id: s.id,
      slug: s.slug,
      name: s.name,
      authMode: s.authMode,
      toolNames: toolNamesByServer.get(s.id) ?? [],
    }));
    const toolNames = memberViews.flatMap((m) =>
      m.missing ? [] : m.toolNames.map((b) => `${m.prefix}__${b}`),
    );
    unifiedData = { members: memberViews, candidates, toolNames };
  }
  const setupReadiness = await loadTemplateSetupReadinessForServer(server);

  // Tool surface preview for template-backed servers: call `materialize`
  // with the raw parameter values (slugs, not ids — pure function; display
  // info only, the actual materialization at /mcp/{slug} resolves to ids).
  // Keep `kind` + `description` so the per-tool Test button can hand the
  // dialog enough context to render its header.
  const previewTools = template
    ? template.materialize(server.parameterValues ?? {}).map((t) => {
        const meta = TOOL_KIND_METADATA[t.kind];
        const name = toolNameForTemplateTool(t);
        const descriptionOverride = descriptionOverrideFor(server.toolOverrides, name);
        const descriptionPolicy = resolveToolDescriptionOverridePolicy(t);
        const defaultDescription = t.description ?? meta?.defaultDescription ?? null;
        return {
          name,
          kind: t.kind,
          title: t.title ?? meta?.defaultTitle ?? t.kind,
          description:
            (descriptionPolicy.enabled ? descriptionOverride : undefined) ?? defaultDescription,
          defaultDescription,
          hasDescriptionOverride: Boolean(descriptionPolicy.enabled && descriptionOverride),
          descriptionPolicy,
          annotations: meta?.defaultAnnotations ?? null,
          params: meta?.params ?? [],
        };
      })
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
          <span className="grid min-w-0 gap-2">
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[12px]">
              <span>{server.slug}</span>
              <span aria-hidden>·</span>
              <span className="min-w-0 truncate" title={endpoint}>
                {endpoint}
              </span>
            </span>
            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
              {server.templateId ? (
                <Badge variant="soft" className="font-mono">
                  {t("templateLabel", { templateId: server.templateId })}
                </Badge>
              ) : null}
              {isUnified ? <UnifiedBadge label={t("unifiedBadge")} /> : null}
              <AuthModeBadge mode={server.authMode} />
              <ResourceTagBadges tags={tags} />
            </span>
          </span>
        }
        action={
          <McpServerActions
            slug={server.slug}
            name={server.name}
            toolCount={
              isUnified
                ? unifiedData!.toolNames.length
                : isTemplateBacked
                  ? previewTools.length
                  : legacyTools.length
            }
            authMode={server.authMode}
            requiredScopes={server.requiredScopes}
          />
        }
      />

      {isUnified ? (
        <UnifiedConfigPanel
          serverSlug={server.slug}
          serverName={server.name}
          members={unifiedData!.members}
          discovery={server.discoveryConfig}
          candidates={unifiedData!.candidates}
        />
      ) : (
        <PlaygroundSessionProvider>
          {isTemplateBacked ? (
            template ? (
              (() => {
                const hasPlayground = previewTools.some((p) => isSessionScopedToolKind(p.kind));
                // Generic: any tool that takes a url/urls input can consume a
                // staged /api/uploads/{id} temp URL, so offer the staging panel.
                const hasUrlTool = previewTools.some((p) => toolKindAcceptsUrlInput(p.kind));

                const toolSurface = (
                  <section className="grid min-w-0 gap-3">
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
                      <span className="text-muted-foreground text-[12px] italic">
                        {t("noTools")}
                      </span>
                    ) : (
                      <div className="grid gap-2">
                        {previewTools.map((tool, i) => (
                          <ToolSpecDisclosure
                            key={`${tool.name}-${i}`}
                            tool={tool}
                            actions={
                              <>
                                <TestToolButton
                                  serverSlug={server.slug}
                                  toolName={tool.name}
                                  toolKind={tool.kind}
                                  description={tool.description}
                                />
                                <TemplateToolDescriptionActions
                                  serverSlug={server.slug}
                                  toolName={tool.name}
                                  currentDescription={tool.description}
                                  defaultDescription={tool.defaultDescription}
                                  hasOverride={tool.hasDescriptionOverride}
                                  policy={tool.descriptionPolicy}
                                />
                              </>
                            }
                          />
                        ))}
                      </div>
                    )}
                  </section>
                );

                const playground = hasPlayground ? (
                  <section className="grid min-w-0 gap-3">
                    <h2 className="text-base font-medium tracking-[-0.01em]">
                      {t("playgroundTitle")}
                    </h2>
                    <p className="text-muted-foreground text-[11px] leading-snug">
                      {t("playgroundSubtitle")}
                    </p>
                    <div className="grid min-w-0 gap-3">
                      <PlaygroundSessionBar />
                      {hasUrlTool ? <PlaygroundStagingPanel /> : null}
                      <PlaygroundFilesPanel serverSlug={server.slug} />
                    </div>
                  </section>
                ) : null;

                return (
                  <div className="mt-8 grid gap-8">
                    <TemplateConfigPanel
                      serverSlug={server.slug}
                      template={{
                        id: template.id,
                        name: template.name,
                        description: template.description,
                        parameters: template.parameters,
                        setup: template.setup,
                        // Edit panel doesn't render the tool list (the surface
                        // panel beside it does); satisfy the type with [].
                        tools: [],
                        toolDescription: null,
                      }}
                      parameterValues={server.parameterValues ?? {}}
                      collections={collections}
                      embeddingModels={embeddingModelOptions}
                      completionModels={completionModelOptions}
                    />
                    {setupReadiness ? (
                      <TemplateSetupReadinessPanel readiness={setupReadiness} />
                    ) : null}
                    {hasPlayground ? (
                      <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_320px]">
                        {toolSurface}
                        {playground}
                      </div>
                    ) : (
                      toolSurface
                    )}
                  </div>
                );
              })()
            ) : (
              <Card className="text-destructive mt-8 px-4 py-8 text-center text-[12px]">
                {t.rich("templateMissing", {
                  templateId: server.templateId ?? "",
                  code: (chunks) => <code className="font-mono">{chunks}</code>,
                })}
              </Card>
            )
          ) : (
            <section className="mt-8 grid gap-3">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-medium tracking-[-0.01em]">
                  {t("toolsHeading", { count: legacyTools.length })}
                </h2>
                <AddSearchToolButton serverSlug={server.slug} collections={collections} />
              </div>
              <McpServerToolsPanel
                serverSlug={server.slug}
                tools={legacyTools.map((leg) => ({
                  id: leg.id,
                  toolKind: leg.toolKind,
                  toolName: leg.toolName,
                  title: leg.title,
                  description: leg.description,
                  config: leg.config,
                }))}
                collections={collections}
              />
            </section>
          )}
        </PlaygroundSessionProvider>
      )}

      {server.authMode === "api_key" ? (
        <div className="mt-8">
          <KeysWithAccessPanel keys={keysWithAccess} />
        </div>
      ) : null}

      <div className="mt-8">
        <UsageSummarySection summary={usage} />
      </div>
    </div>
  );
}
