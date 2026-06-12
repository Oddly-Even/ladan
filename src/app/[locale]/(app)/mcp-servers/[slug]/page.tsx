import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";

import { requireCan } from "@/lib/auth/authz";
import { loadMcpServerBySlug } from "@/lib/mcp/mcp-servers";
import {
  getMcpTemplate,
  resolveToolDescriptionOverridePolicy,
  toolNameForTemplateTool,
} from "@/lib/mcp/templates";
import { listResourceTagsById } from "@/lib/resource-tags";
import { loadConfig } from "@/lib/config";
import { mcpServerUsageSummary } from "@/lib/usage/summary";
import { UsageSummarySection } from "@/app/[locale]/(app)/_components/usage-summary-section";
import { ResourceTagBadges } from "@/app/[locale]/(app)/_components/resource-tag-badges";
import { PageHeader } from "@/components/ui/page-header";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { McpServerActions } from "../mcp-server-actions";
import { McpServerTitleEditor } from "./_components/mcp-server-title-editor";
import { listApiKeys } from "@/lib/auth/api-keys";
import { listCompletionModels } from "@/lib/providers/completion-models";
import { KeysWithAccessPanel, type GrantOnEndpointRow } from "./_components/keys-with-access-panel";
import { McpServerPlaygroundPanel } from "./_components/mcp-server-playground-panel";
import { AuthModeBadge } from "../auth-mode-badge";
import { ManagementBadge } from "../management-badge";
import { TOOL_KIND_METADATA } from "@/lib/mcp/tools/tool-metadata";
import { anyToolKindAllowedByCapabilities } from "@/lib/mcp/tools/capabilities";
import { defaultToolTitle } from "@/lib/mcp/i18n/tool-titles";
import { descriptionOverrideFor } from "@/lib/mcp/tool-overrides";
import type { AppLocale } from "@/i18n/routing";
import { ToolSpecDisclosure, type ToolSpecItem } from "./_components/tool-spec-disclosure";
import { ToolListReveal } from "./_components/tool-list-reveal";
import { ServerDescriptionActions } from "./_components/server-description-actions";
import { EndpointConfigCard } from "./_components/endpoint-config-card";
import { DcatPanel } from "./_components/dcat-panel";
import { loadTemplateFormOptions } from "../_components/load-template-form-options";
import { listTemplatesAction } from "@/app/actions/mcp-templates";
import { ConnectPanel } from "./_components/connect-panel";
import { EndpointDetailTabs } from "./_components/endpoint-detail-tabs";
import {
  ENDPOINT_DETAIL_TABS,
  type EndpointDetailTab,
} from "./_components/endpoint-detail-tabs-meta";
// Side-effect: register templates so getMcpTemplate resolves them.
import "@/mcp-templates";

export const dynamic = "force-dynamic";

// OpenWebUI integration references. Docs live in `docs/**` (English-only markdown,
// not served by the operator UI), and the file-bridge artifact lives in the repo —
// both are linked at GitHub, not in-app paths.
const DOCS_OPENWEBUI_URL = "https://github.com/Oddly-Even/ladan/blob/main/docs/openwebui.md";
const BRIDGE_ARTIFACT_URL =
  "https://raw.githubusercontent.com/oddly-even/ladan/main/integrations/openwebui/ladan_file_bridge.owui-tool.json";

// Tools above this count collapse behind a "show more" toggle.
const TOOL_PREVIEW_VISIBLE = 6;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("McpServers.detail");
  return { title: t("metaTitle") };
}

/**
 * Endpoint detail — a **read-only infra registry** view (plus the template
 * config form). An endpoint's per-consumer scope (collections, capabilities)
 * lives on the Access grant, and testing happens there too. So this page
 * shows: identity + auth + tags, the Connect read-out, the template
 * configuration, a read-only preview of the full (unclamped) tool surface,
 * and which grants reach this endpoint.
 */
export default async function McpServerDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ tab?: string }>;
}) {
  await requireCan("manage", "McpServer");
  const { slug } = await params;
  const { tab } = await searchParams;
  const initialTab: EndpointDetailTab = (ENDPOINT_DETAIL_TABS as readonly string[]).includes(
    tab ?? "",
  )
    ? (tab as EndpointDetailTab)
    : "connect";
  const t = await getTranslations("McpServers.detail");
  // Operator UI locale — used to resolve localized default tool titles for kinds
  // that have no TOOL_KIND_METADATA entry. The route is under [locale], so the
  // active value is always a valid AppLocale.
  const locale = (await getLocale()) as AppLocale;

  const server = await loadMcpServerBySlug(slug);
  if (!server) notFound();

  const [usage, allKeys, tags, completionModelRows] = await Promise.all([
    mcpServerUsageSummary(server.id),
    server.authMode === "api_key" ? listApiKeys() : Promise.resolve([]),
    listResourceTagsById("mcp_server", server.id),
    listCompletionModels(),
  ]);
  const completionModels = completionModelRows.map((m) => ({ id: m.id, name: m.name }));
  const baseUrl = loadConfig().PUBLIC_BASE_URL.replace(/\/+$/, "");
  const endpoint = `${baseUrl}/mcp/${server.slug}`;
  const template = getMcpTemplate(server.templateId) ?? null;
  const isManagement = server.templateId === "management";

  // Read-only preview of the full (unclamped) tool surface: materialize
  // against the raw parameter values (pure function, display only — the wire
  // resolves slugs → ids).
  const tools: ToolSpecItem[] = template
    ? template.materialize(server.parameterValues ?? {}).map((td) => {
        const meta = TOOL_KIND_METADATA[td.kind];
        const name = toolNameForTemplateTool(td);
        const override = descriptionOverrideFor(server.toolOverrides, name);
        const policy = resolveToolDescriptionOverridePolicy(td);
        return {
          name,
          kind: td.kind,
          title: td.title ?? defaultToolTitle(td.kind, locale) ?? td.kind,
          description:
            (policy.enabled ? override : undefined) ??
            td.description ??
            meta?.defaultDescription ??
            null,
          annotations: meta?.defaultAnnotations ?? null,
          params: meta?.params ?? [],
        };
      })
    : [];

  const toolCards = tools.map((tool) => <ToolSpecDisclosure key={tool.name} tool={tool} />);

  // Every active mcp-surface grant authenticates on this endpoint, but only
  // grants whose capability ceiling reaches at least one tool here can do
  // anything — list those. Keeps unscoped keys off the management endpoint,
  // whose surface is entirely explicit-only.
  const toolKinds = tools.map((tool) => tool.kind);
  const keysWithAccess: GrantOnEndpointRow[] = allKeys
    .filter(
      (k) =>
        k.revokedAt === null &&
        k.surfaces.includes("mcp") &&
        anyToolKindAllowedByCapabilities(toolKinds, k.capabilities),
    )
    .map((k) => ({
      id: k.id,
      name: k.name,
      tokenPreview: k.tokenPreview,
      revoked: k.revokedAt !== null,
      ceilinged: k.collectionIds.length > 0 || k.capabilities !== null,
    }));

  // The editable surface on this read-only page: the server's tool + model
  // configuration (toggles, synthesis / judge / rerank / groundedness model
  // pickers, sampling, strings). The `TemplateForUi` carries the capability
  // grouping the config form lays out from. Hidden templates
  // (management / openwebui-models) aren't in the list, so they get no card —
  // which is correct.
  const templateForUi =
    (await listTemplatesAction()).find((x) => x.id === server.templateId) ?? null;
  const formOptions = templateForUi ? await loadTemplateFormOptions() : null;

  return (
    <div>
      <PageHeader
        backHref="/mcp-servers"
        backLabel={t("backLabel")}
        title={<McpServerTitleEditor slug={server.slug} name={server.name} />}
        subtitle={
          <span className="grid min-w-0 gap-2">
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[12px]">
              <span>{server.slug}</span>
            </span>
            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
              {isManagement ? (
                <ManagementBadge label={t("managementBadge")} />
              ) : (
                <Badge variant="soft" className="font-mono">
                  {t("templateLabel", { templateId: server.templateId })}
                </Badge>
              )}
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
            toolCount={tools.length}
            authMode={server.authMode}
            requiredScopes={server.requiredScopes}
          />
        }
      />

      <Card className="mb-5 px-4 py-3">
        <ServerDescriptionActions serverSlug={server.slug} description={server.description} />
      </Card>

      <EndpointDetailTabs
        initialTab={initialTab}
        connect={
          /* Connect surface: the MCP wire endpoint (all auth modes), the OpenAPI
             tool-server projection (api_key / none only — oauth stays MCP-only),
             and the DCAT-AP publishing surface for file-bearing templates. */
          <div className="grid gap-4">
            <ConnectPanel
              mcpEndpoint={endpoint}
              openApiUrl={server.authMode === "oauth" ? null : `${endpoint}/openapi.json`}
              authMode={server.authMode}
              defaultExposure={template?.discoveryConfig?.enabled ? "discovery" : "flat"}
              docsUrl={DOCS_OPENWEBUI_URL}
              bridgeUrl={BRIDGE_ARTIFACT_URL}
              needsBridge={server.authMode === "api_key"}
            />
            {template?.files ? (
              <DcatPanel
                serverSlug={server.slug}
                authMode={server.authMode}
                publicBaseUrl={baseUrl}
                initialConfig={server.dcat ?? null}
              />
            ) : null}
          </div>
        }
        configuration={
          templateForUi && formOptions ? (
            <EndpointConfigCard
              serverSlug={server.slug}
              template={templateForUi}
              initialValues={server.parameterValues ?? {}}
              modelOptions={formOptions.modelOptions}
              collectionOptions={formOptions.collectionOptions}
            />
          ) : null
        }
        tools={
          /* Tool surface (left) + try-in-chat playground (right) — the same
             two-column layout as the grant page's Tools tab, with the scope
             (Full access / a grant) chosen here instead of the endpoint. */
          <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_320px]">
            <section className="grid min-w-0 gap-3">
              <h2 className="text-base font-medium tracking-[-0.01em]">{t("toolSurfaceTitle")}</h2>
              <p className="text-muted-foreground text-[11px] leading-snug">
                {t("toolSurfaceReadonlyHint")}
              </p>
              {tools.length === 0 ? (
                <span className="text-muted-foreground text-[12px] italic">{t("noTools")}</span>
              ) : (
                <ToolListReveal
                  pinned={toolCards.slice(0, TOOL_PREVIEW_VISIBLE)}
                  collapsible={toolCards.slice(TOOL_PREVIEW_VISIBLE)}
                />
              )}
            </section>
            {tools.length > 0 ? (
              <McpServerPlaygroundPanel
                serverSlug={server.slug}
                grants={keysWithAccess.map((k) => ({ id: k.id, name: k.name }))}
                completionModels={completionModels}
              />
            ) : null}
          </div>
        }
        usage={
          <div className="grid gap-8">
            <KeysWithAccessPanel keys={keysWithAccess} authMode={server.authMode} />
            <UsageSummarySection summary={usage} />
          </div>
        }
      />
    </div>
  );
}
