import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";

import { requireCan } from "@/lib/auth/authz";
import { listCollections } from "@/lib/providers/collections";
import { listEmbeddingModels } from "@/lib/providers/embedding-models";
import { listCompletionModels } from "@/lib/providers/completion-models";
import { listTranscriptionModels } from "@/lib/providers/transcription-models";
import {
  listGatewaysReferencingMember,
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
import { ManagementBadge } from "../management-badge";
import { DiscoveryPanel } from "./_components/discovery-panel";
import { TestToolButton } from "@/app/[locale]/(app)/_components/test-tool-button";
import { PlaygroundSessionProvider } from "@/app/[locale]/(app)/_components/playground-session-context";
import { TOOL_KIND_METADATA } from "@/lib/mcp/tools/tool-metadata";
import { defaultToolTitle } from "@/lib/mcp/i18n/tool-titles";
import { enrichToolView } from "@/lib/mcp/templates/tool-view";
import type { AppLocale } from "@/i18n/routing";
import { descriptionOverrideFor } from "@/lib/mcp/tool-overrides";
import {
  deriveTemplateToolCapabilities,
  resolveToolDescriptionOverridePolicy,
  toolNameForTemplateTool,
} from "@/lib/mcp/templates";
import type { TemplateToolDef } from "@/lib/mcp/templates";
import { ToolSpecDisclosure, type ToolSpecItem } from "./_components/tool-spec-disclosure";
import { ToolListReveal } from "./_components/tool-list-reveal";
import { ToolFlowProvider, ToolFlowTrigger } from "./_components/tool-flow-provider";
import { toFlowTool, type FlowToolSummary } from "@/lib/mcp/tools/flow-tool-summary";
import { TemplateToolDescriptionActions } from "./_components/template-tool-description-actions";
import { ToolCapabilityList, type CapabilityToolView } from "./_components/tool-capability-card";
import { DataSourcePanel } from "./_components/data-source-panel";
import { ServerDescriptionActions } from "./_components/server-description-actions";
import { ConnectPanel } from "./_components/connect-panel";
import { loadTemplateSetupReadinessForServer } from "@/lib/mcp/template-setup";
import { TemplateSetupReadinessPanel } from "./_components/template-setup-readiness-panel";
import { UnifiedConfigPanel, type UnifiedMemberView } from "./_components/unified-config-panel";
import { PlaygroundChatLauncher } from "./_components/playground-chat-launcher";
// Side-effect: register templates so getMcpTemplate resolves them.
import "@/mcp-templates";

export const dynamic = "force-dynamic";

// OpenWebUI integration references. Docs live in `docs/**` (English-only markdown,
// not served by the operator UI), and the file-bridge artifact lives in the repo —
// both are linked at GitHub, not in-app paths.
const DOCS_OPENWEBUI_URL = "https://github.com/Oddly-Even/ladan/blob/main/docs/openwebui.md";
const BRIDGE_ARTIFACT_URL =
  "https://raw.githubusercontent.com/oddly-even/ladan/main/integrations/openwebui/ladan_file_bridge.owui-tool.json";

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
  // Operator UI locale — used to resolve localized default tool titles for kinds
  // that have no TOOL_KIND_METADATA entry (overview, ask_user, browse_documents, …).
  // The route is under [locale], so the active value is always a valid AppLocale.
  const locale = (await getLocale()) as AppLocale;

  const server = await loadMcpServerBySlug(slug);
  if (!server) notFound();

  const [
    collectionRows,
    models,
    completionModelRows,
    transcriptionModelRows,
    usage,
    keysWithAccess,
    tags,
    usedByGateways,
  ] = await Promise.all([
    listCollections(),
    listEmbeddingModels(),
    listCompletionModels(),
    listTranscriptionModels(),
    mcpServerUsageSummary(server.id),
    server.authMode === "api_key" ? listApiKeysForMcpServer(server.id) : Promise.resolve([]),
    listResourceTagsById("mcp_server", server.id),
    listGatewaysReferencingMember(server.id),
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
  const defaultCompletionModelId = completionModelRows.find((m) => m.isDefault)?.id;
  const defaultTranscriptionModelId = transcriptionModelRows.find((m) => m.isDefault)?.id;

  const isUnified = server.members != null;
  const isTemplateBacked = !isUnified && server.templateId !== null;
  const template = server.templateId ? getMcpTemplate(server.templateId) : null;
  const isManagement = server.templateId === "management";

  // Progressive discovery is enabled by the gateway row (`discoveryConfig`) OR
  // by the backing template (the management template declares it). When on, the
  // wire exposes only search_tools/load_tools + the pinned tools; we mirror that
  // on the detail page instead of dumping the whole catalog with Test buttons.
  const discoveryEnabled = isUnified
    ? !!server.discoveryConfig?.enabled
    : !!template?.discoveryConfig?.enabled;
  const discoveryPinned = new Set(
    isUnified ? (server.discoveryConfig?.pinned ?? []) : (template?.discoveryConfig?.pinned ?? []),
  );

  // A gateway tool, ready for the testable tool surface. `pinned` marks tools
  // always visible on the wire; `testable` is false for the meta-tools and (in
  // code mode) the member tools, which aren't directly callable on the wire.
  // `reach` labels how a non-testable tool is reached.
  type GatewayTool = ToolSpecItem & {
    pinned: boolean;
    testable: boolean;
    reach?: "discovery" | "code";
    // Synthetic wire meta-tool (search_tools/load_tools/search_docs/run_code) —
    // always kept visible, never collapsed behind the "show more" toggle.
    meta?: boolean;
  };

  // The two discovery meta-tools, surfaced so the operator sees the real wire
  // shape. Shared by the gateway and management surfaces; they aren't testable.
  const discoveryMetaTools: GatewayTool[] = discoveryEnabled
    ? (["search_tools", "load_tools"] as const).map((name) => ({
        name,
        kind: "discovery",
        title: name,
        description: t(
          name === "search_tools" ? "discoverySearchToolsDesc" : "discoveryLoadToolsDesc",
        ),
        annotations: null,
        params: [],
        pinned: false,
        testable: false,
        meta: true,
      }))
    : [];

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
    gatewayTools: GatewayTool[];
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

    // The gateway's exposure mode: null (flat), "discovery", or "code".
    const exposureMode = server.discoveryConfig?.enabled
      ? (server.discoveryConfig.mode ?? "discovery")
      : null;
    const codeMode = exposureMode === "code";

    // Materialize every member's tools (with kind, for the Test dialog),
    // prefixed by the member's namespace, marking pinned ones. In code mode the
    // member tools aren't on the wire (reached from run_code), so not testable.
    const pinnedSet = new Set(server.discoveryConfig?.pinned ?? []);
    const memberTools: GatewayTool[] = [];
    for (const m of server.members ?? []) {
      const ms = byId.get(m.serverId);
      if (!ms || ms.members != null) continue;
      if (ms.templateId) {
        const tpl = getMcpTemplate(ms.templateId);
        if (!tpl) continue;
        for (const def of tpl.materialize(ms.parameterValues ?? {})) {
          const name = `${m.prefix}__${toolNameForTemplateTool(def)}`;
          const meta = TOOL_KIND_METADATA[def.kind];
          memberTools.push({
            name,
            kind: def.kind,
            title: def.title ?? defaultToolTitle(def.kind, locale) ?? def.kind,
            description: def.description ?? meta?.defaultDescription ?? null,
            annotations: meta?.defaultAnnotations ?? null,
            params: meta?.params ?? [],
            pinned: pinnedSet.has(name),
            testable: !codeMode,
            reach: codeMode ? "code" : undefined,
          });
        }
      } else {
        for (const row of await listToolsForMcpServer(ms.id)) {
          const name = `${m.prefix}__${row.toolName}`;
          const meta = TOOL_KIND_METADATA[row.toolKind];
          memberTools.push({
            name,
            kind: row.toolKind,
            title: row.title ?? defaultToolTitle(row.toolKind, locale) ?? row.toolKind,
            description: row.description ?? meta?.defaultDescription ?? null,
            annotations: meta?.defaultAnnotations ?? null,
            params: meta?.params ?? [],
            pinned: pinnedSet.has(name),
            testable: !codeMode,
            reach: codeMode ? "code" : undefined,
          });
        }
      }
    }
    // The gateway wire's meta-tools depend on the mode: code mode exposes
    // search_docs/run_code, discovery exposes search_tools/load_tools, flat none.
    const metaTools: GatewayTool[] = codeMode
      ? (["search_docs", "run_code"] as const).map((name) => ({
          name,
          kind: "code",
          title: name,
          description: t(name === "search_docs" ? "codeSearchDocsDesc" : "codeRunCodeDesc"),
          annotations: null,
          params: [],
          pinned: false,
          testable: false,
          reach: "code",
          meta: true,
        }))
      : exposureMode === "discovery"
        ? (["search_tools", "load_tools"] as const).map((name) => ({
            name,
            kind: "discovery",
            title: name,
            description: t(
              name === "search_tools" ? "discoverySearchToolsDesc" : "discoveryLoadToolsDesc",
            ),
            annotations: null,
            params: [],
            pinned: false,
            testable: false,
            reach: "discovery",
            meta: true,
          }))
        : [];

    unifiedData = {
      members: memberViews,
      candidates,
      toolNames,
      gatewayTools: [...metaTools, ...memberTools],
    };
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
          title: t.title ?? defaultToolTitle(t.kind, locale) ?? t.kind,
          description:
            (descriptionPolicy.enabled ? descriptionOverride : undefined) ?? defaultDescription,
          defaultDescription,
          hasDescriptionOverride: Boolean(descriptionPolicy.enabled && descriptionOverride),
          descriptionPolicy,
          annotations: meta?.defaultAnnotations ?? null,
          params: meta?.params ?? [],
          pinned: discoveryPinned.has(name),
        };
      })
    : [];

  // Legacy/freeform path: load tool rows for the existing panel.
  const legacyTools = isTemplateBacked ? [] : await listToolsForMcpServer(server.id);

  // File-upload surface (session id + temp uploads + ingested files). Shown for
  // every server — the chat preview can stage/ingest files regardless of the
  // server's per-tool surface, and gateways flatten member tools that may
  // accept files. Harmless when no tool consumes files; it just sits there.
  const filePanels = (
    <section className="grid min-w-0 gap-3">
      <h2 className="text-base font-medium tracking-[-0.01em]">{t("playgroundTitle")}</h2>
      <p className="text-muted-foreground text-[11px] leading-snug">{t("playgroundSubtitle")}</p>
      <div className="grid min-w-0 gap-3">
        <PlaygroundSessionBar />
        <PlaygroundStagingPanel />
        <PlaygroundFilesPanel serverSlug={server.slug} />
      </div>
    </section>
  );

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
            </span>
            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
              {isManagement ? (
                <ManagementBadge label={t("managementBadge")} />
              ) : server.templateId ? (
                <Badge variant="soft" className="font-mono">
                  {t("templateLabel", { templateId: server.templateId })}
                </Badge>
              ) : null}
              {isUnified ? <UnifiedBadge label={t("unifiedBadge")} /> : null}
              <AuthModeBadge mode={server.authMode} />
              <ResourceTagBadges
                tags={isManagement ? tags.filter((tag) => tag.key !== "template:management") : tags}
              />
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
            usedByGateways={usedByGateways.map((g) => g.name)}
          />
        }
      />

      <Card className="mb-8 px-4 py-3">
        <ServerDescriptionActions serverSlug={server.slug} description={server.description} />
      </Card>

      {/* Connect surface: the MCP wire endpoint (all auth modes) plus the OpenAPI
          tool-server projection (api_key / none only — oauth stays MCP-only). */}
      <ConnectPanel
        mcpEndpoint={endpoint}
        openApiUrl={server.authMode === "oauth" ? null : `${endpoint}/openapi.json`}
        authMode={server.authMode}
        docsUrl={DOCS_OPENWEBUI_URL}
        bridgeUrl={BRIDGE_ARTIFACT_URL}
        needsBridge={server.authMode === "api_key"}
      />

      {isUnified ? (
        <PlaygroundSessionProvider>
          <UnifiedConfigPanel
            serverSlug={server.slug}
            serverName={server.name}
            members={unifiedData!.members}
            discovery={server.discoveryConfig}
            candidates={unifiedData!.candidates}
          />
          <div className="mt-8 grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_320px]">
            <ToolFlowProvider tools={unifiedData!.gatewayTools.map(toFlowTool)}>
              <section className="grid min-w-0 gap-3">
                <h2 className="text-base font-medium tracking-[-0.01em]">
                  {t("toolSurfaceTitle")}
                </h2>
                <p className="text-muted-foreground text-[11px] leading-snug">
                  {server.discoveryConfig?.mode === "code"
                    ? t("gatewayToolSurfaceHintCode")
                    : t("gatewayToolSurfaceHint")}
                </p>
                {unifiedData!.gatewayTools.length === 0 ? (
                  <span className="text-muted-foreground text-[12px] italic">{t("noTools")}</span>
                ) : (
                  (() => {
                    const renderGatewayCard = (tool: GatewayTool, key: string) => (
                      <ToolSpecDisclosure
                        key={key}
                        tool={tool}
                        actions={
                          <>
                            <ToolFlowTrigger name={tool.name} />
                            {tool.pinned ? (
                              <Badge variant="soft" className="text-[10px]">
                                {t("pinnedBadge")}
                              </Badge>
                            ) : null}
                            {tool.testable ? (
                              <TestToolButton
                                serverSlug={server.slug}
                                toolName={tool.name}
                                toolKind={tool.kind}
                                description={tool.description}
                              />
                            ) : (
                              <Badge variant="outline" className="text-[10px]">
                                {t(tool.reach === "code" ? "codeBadge" : "discoveryBadge")}
                              </Badge>
                            )}
                          </>
                        }
                      />
                    );
                    const gw = unifiedData!.gatewayTools;
                    return (
                      <ToolListReveal
                        pinned={gw
                          .filter((tool) => tool.meta || tool.pinned)
                          .map((tool, i) => renderGatewayCard(tool, `pin-${tool.name}-${i}`))}
                        collapsible={gw
                          .filter((tool) => !tool.meta && !tool.pinned)
                          .map((tool, i) => renderGatewayCard(tool, `col-${tool.name}-${i}`))}
                      />
                    );
                  })()
                )}
              </section>
            </ToolFlowProvider>
            {filePanels}
          </div>
          <PlaygroundChatLauncher
            serverSlug={server.slug}
            completionModels={completionModelOptions}
          />
        </PlaygroundSessionProvider>
      ) : (
        <PlaygroundSessionProvider>
          {isTemplateBacked ? (
            template ? (
              (() => {
                // Templates that expose toggleable tools (e.g. knowledge) get the
                // per-tool capability surface: one card per tool with an on/off
                // switch + inline settings, replacing the separate Konfiguration
                // panel. Templates without toggles keep the plain list below.
                const capabilities = deriveTemplateToolCapabilities(
                  template,
                  server.parameterValues ?? {},
                );
                // Only templates with a genuinely switchable tool get the
                // capability surface. A template whose only flags are locked
                // (file-workbench / audio-transcription: file upload is always
                // on) keeps the plain list + config box below.
                const hasSwitchableTool = capabilities.toggles.some(
                  (tg) => !(tg.flagDecl.type === "boolean" && tg.flagDecl.locked),
                );
                const useCapabilityUi = !discoveryEnabled && hasSwitchableTool;
                if (useCapabilityUi) {
                  const enrichToolDef = (
                    def: TemplateToolDef,
                    active: boolean,
                  ): CapabilityToolView =>
                    enrichToolView(def, { locale, toolOverrides: server.toolOverrides, active });
                  const coreView = {
                    tools: capabilities.coreToolDefs.map((def) => enrichToolDef(def, true)),
                    settings: capabilities.coreSettings,
                  };
                  const toggleViews = capabilities.toggles.map((cap) => ({
                    flagKey: cap.flagKey,
                    flagDecl: cap.flagDecl,
                    tools: cap.toolDefs.map((def) => enrichToolDef(def, cap.enabled)),
                    dependents: cap.dependents,
                    requiredToEnableKeys: cap.requiredToEnableKeys,
                    enabled: cap.enabled,
                    requiresConfig: cap.requiresConfig,
                  }));
                  // Every tool the capability cards render — including disabled
                  // toggles — so each card's "View flow" trigger resolves.
                  const capabilityFlowTools: FlowToolSummary[] = [
                    ...coreView.tools,
                    ...toggleViews.flatMap((tg) => tg.tools),
                  ].map(toFlowTool);
                  return (
                    <div className="mt-8 grid gap-8">
                      <DataSourcePanel
                        serverSlug={server.slug}
                        templateId={template.id}
                        parameterValues={server.parameterValues ?? {}}
                        dataSourceParams={capabilities.dataSourceParams}
                        collections={collections}
                        embeddingModels={embeddingModelOptions}
                        completionModels={completionModelOptions}
                      />
                      {setupReadiness ? (
                        <TemplateSetupReadinessPanel readiness={setupReadiness} />
                      ) : null}
                      <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_320px]">
                        <ToolFlowProvider tools={capabilityFlowTools}>
                          <section className="grid min-w-0 gap-3">
                            <h2 className="text-base font-medium tracking-[-0.01em]">
                              {t("toolSurfaceTitle")}
                            </h2>
                            <p className="text-muted-foreground text-[11px] leading-snug">
                              {t("capabilitySurfaceHint")}
                            </p>
                            <ToolCapabilityList
                              serverSlug={server.slug}
                              templateId={template.id}
                              parameterValues={server.parameterValues ?? {}}
                              collections={collections}
                              embeddingModels={embeddingModelOptions}
                              completionModels={completionModelOptions}
                              defaultCompletionModelId={defaultCompletionModelId}
                              defaultTranscriptionModelId={defaultTranscriptionModelId}
                              core={coreView}
                              toggles={toggleViews}
                            />
                          </section>
                        </ToolFlowProvider>
                        {filePanels}
                      </div>
                      <PlaygroundChatLauncher
                        serverSlug={server.slug}
                        completionModels={completionModelOptions}
                      />
                    </div>
                  );
                }

                // Tools reachable from this surface's "View flow" triggers (the
                // discovery meta-tools are only present in discovery mode).
                const previewFlowTools: FlowToolSummary[] = [
                  ...(discoveryEnabled ? discoveryMetaTools : []),
                  ...previewTools,
                ].map(toFlowTool);

                // Discovery-enabled templates (management) mirror the gateway
                // surface: the search_tools/load_tools meta-tools, pinned badges,
                // and a `discovery` badge in place of the Test button (management
                // ops aren't playable in the per-tool dialog — test via the chat).
                // Description editing stays available. Other templates keep the
                // plain list with working Test buttons.
                const toolSurface = discoveryEnabled ? (
                  <section className="grid min-w-0 gap-3">
                    <h2 className="text-base font-medium tracking-[-0.01em]">
                      {t("toolSurfaceTitle")}
                    </h2>
                    <p className="text-muted-foreground text-[11px] leading-snug">
                      {t("discoveryToolSurfaceHint")}
                    </p>
                    {(() => {
                      const renderPreviewCard = (
                        tool: (typeof previewTools)[number],
                        key: string,
                      ) => (
                        <ToolSpecDisclosure
                          key={key}
                          tool={tool}
                          actions={
                            <>
                              <ToolFlowTrigger name={tool.name} />
                              {tool.pinned ? (
                                <Badge variant="soft" className="text-[10px]">
                                  {t("pinnedBadge")}
                                </Badge>
                              ) : null}
                              <Badge variant="outline" className="text-[10px]">
                                {t("discoveryBadge")}
                              </Badge>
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
                      );
                      return (
                        <ToolListReveal
                          pinned={
                            <>
                              {discoveryMetaTools.map((tool, i) => (
                                <ToolSpecDisclosure
                                  key={`meta-${tool.name}-${i}`}
                                  tool={tool}
                                  actions={
                                    <>
                                      <ToolFlowTrigger name={tool.name} />
                                      <Badge variant="outline" className="text-[10px]">
                                        {t("discoveryBadge")}
                                      </Badge>
                                    </>
                                  }
                                />
                              ))}
                              {previewTools
                                .filter((tool) => tool.pinned)
                                .map((tool, i) => renderPreviewCard(tool, `pin-${tool.name}-${i}`))}
                            </>
                          }
                          collapsible={previewTools
                            .filter((tool) => !tool.pinned)
                            .map((tool, i) => renderPreviewCard(tool, `col-${tool.name}-${i}`))}
                        />
                      );
                    })()}
                  </section>
                ) : (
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
                      <ToolListReveal
                        collapsible={previewTools.map((tool, i) => (
                          <ToolSpecDisclosure
                            key={`${tool.name}-${i}`}
                            tool={tool}
                            actions={
                              <>
                                <ToolFlowTrigger name={tool.name} />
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
                      />
                    )}
                  </section>
                );

                return (
                  <div className="mt-8 grid gap-8">
                    {/* Hide the Configuration panel for templates with nothing
                        to configure (e.g. management has no parameters) — it
                        would otherwise render an empty card + dead Edit button. */}
                    {Object.keys(template.parameters).length > 0 ? (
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
                    ) : null}
                    {setupReadiness ? (
                      <TemplateSetupReadinessPanel readiness={setupReadiness} />
                    ) : null}
                    {discoveryEnabled ? (
                      <DiscoveryPanel
                        enabled
                        pinned={[...discoveryPinned]}
                        help={t("discoveryHelp")}
                      />
                    ) : null}
                    <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_320px]">
                      <ToolFlowProvider tools={previewFlowTools}>{toolSurface}</ToolFlowProvider>
                      {filePanels}
                    </div>
                    <PlaygroundChatLauncher
                      serverSlug={server.slug}
                      completionModels={completionModelOptions}
                    />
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
            <div className="mt-8">
              <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_320px]">
                <ToolFlowProvider
                  tools={legacyTools.map((leg) =>
                    toFlowTool({
                      name: leg.toolName,
                      kind: leg.toolKind,
                      title:
                        leg.title ?? TOOL_KIND_METADATA[leg.toolKind]?.defaultTitle ?? leg.toolKind,
                      description: leg.description,
                      params: TOOL_KIND_METADATA[leg.toolKind]?.params,
                    }),
                  )}
                >
                  <section className="grid min-w-0 gap-3">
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
                </ToolFlowProvider>
                {filePanels}
              </div>
              <PlaygroundChatLauncher
                serverSlug={server.slug}
                completionModels={completionModelOptions}
              />
            </div>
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
