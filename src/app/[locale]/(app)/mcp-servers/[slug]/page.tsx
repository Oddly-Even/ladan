import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";

import { requireCan } from "@/lib/auth/authz";
import { getSession } from "@/lib/auth/session";
import { loadCreators } from "@/lib/audit/creators";
import { CreatedByMeta } from "@/components/ui/created-by";
import { loadMcpServerBySlug } from "@/lib/mcp/mcp-servers";
import { getMcpTemplate } from "@/lib/mcp/templates";
import { enrichToolView } from "@/lib/mcp/templates/tool-view";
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
import { KeysWithAccessPanel, type GrantOnEndpointRow } from "./_components/keys-with-access-panel";
import { AuthModeBadge } from "../auth-mode-badge";
import { ManagementBadge } from "../management-badge";
import { anyToolKindAllowedByCapabilities } from "@/lib/mcp/tools/capabilities";
import { mapServicesByGrantIds } from "@/lib/services/relations";
import { AffectedServicesWarning } from "@/app/[locale]/(app)/_components/service-refs";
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
  // Operator UI locale — passed to `enrichToolView` to resolve localized default
  // tool titles. The route is under [locale], so the value is always a valid
  // AppLocale.
  const locale = (await getLocale()) as AppLocale;

  const server = await loadMcpServerBySlug(slug);
  if (!server) notFound();

  const [usage, allKeys, tags] = await Promise.all([
    mcpServerUsageSummary(server.id),
    server.authMode === "api_key" ? listApiKeys() : Promise.resolve([]),
    listResourceTagsById("mcp_server", server.id),
  ]);
  const baseUrl = loadConfig().PUBLIC_BASE_URL.replace(/\/+$/, "");
  const endpoint = `${baseUrl}/mcp/${server.slug}`;
  const template = getMcpTemplate(server.templateId) ?? null;
  const isManagement = server.templateId === "management";

  // Read-only preview of the full (unclamped) tool surface: materialize
  // against the raw parameter values (pure function, display only — the wire
  // resolves slugs → ids).
  const tools: ToolSpecItem[] = template
    ? template
        .materialize(server.parameterValues ?? {})
        .map((td) =>
          enrichToolView(td, { locale, toolOverrides: server.toolOverrides, active: true }),
        )
    : [];

  const toolCards = tools.map((tool) => <ToolSpecDisclosure key={tool.name} tool={tool} />);

  // Every active mcp-surface grant authenticates on this endpoint, but only
  // grants whose capability ceiling reaches at least one tool here can do
  // anything — list those. Keeps unscoped keys off the management endpoint,
  // whose surface is entirely explicit-only.
  const toolKinds = tools.map((tool) => tool.kind);
  const reachingKeys = allKeys.filter(
    (k) =>
      k.revokedAt === null &&
      k.surfaces.includes("mcp") &&
      anyToolKindAllowedByCapabilities(toolKinds, k.capabilities),
  );
  // Label each grant by its owning service — the endpoint's config/deletion
  // impact is expressed in services, not raw credentials.
  const serviceByGrant = await mapServicesByGrantIds(reachingKeys.map((k) => k.id));
  const keysWithAccess: GrantOnEndpointRow[] = reachingKeys.map((k) => {
    const owner = serviceByGrant.get(k.id);
    return {
      id: k.id,
      name: k.name,
      tokenPreview: k.tokenPreview,
      revoked: k.revokedAt !== null,
      ceilinged: k.collectionIds.length > 0 || k.capabilities !== null,
      service: owner
        ? { id: owner.id, slug: owner.slug, name: owner.name, archived: owner.archived }
        : null,
    };
  });
  const affectedServices = [
    ...new Map(
      keysWithAccess.flatMap((k) => (k.service ? [[k.service.id, k.service] as const] : [])),
    ).values(),
  ];

  // The editable surface on this read-only page: the server's tool + model
  // configuration (toggles, synthesis / judge / rerank / groundedness model
  // pickers, sampling, strings). The `TemplateForUi` carries the capability
  // grouping the config form lays out from. Hidden templates
  // (management / openwebui-models) aren't in the list, so they get no card —
  // which is correct.
  const templateForUi =
    (await listTemplatesAction()).find((x) => x.id === server.templateId) ?? null;
  const formOptions = templateForUi ? await loadTemplateFormOptions() : null;

  const session = await getSession();
  const createdBy = (await loadCreators("mcp_server", [server.id])).get(server.id) ?? null;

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
            <CreatedByMeta
              createdAtIso={new Date(server.createdAt).toISOString()}
              createdBy={createdBy}
              createdByIsSelf={
                !!createdBy && createdBy.kind === "operator" && createdBy.ref === session?.userId
              }
            />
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
              openApiUrl={
                server.authMode === "oauth" || server.authMode === "enterprise_oauth"
                  ? null
                  : `${endpoint}/openapi.json`
              }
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
            <div className="grid gap-4">
              {/* Reconfiguring the endpoint changes the tool surface every
                  listed service reaches through its channel grants. */}
              <AffectedServicesWarning
                services={affectedServices}
                anchor="channels"
                description={t("configAffectsServices")}
              />
              <EndpointConfigCard
                serverSlug={server.slug}
                template={templateForUi}
                initialValues={server.parameterValues ?? {}}
                modelOptions={formOptions.modelOptions}
                collectionOptions={formOptions.collectionOptions}
              />
            </div>
          ) : null
        }
        tools={
          /* The full tool surface this endpoint exposes (read-only). Testing
             happens on the grant (Access) page, which scopes the surface per
             integration and hosts the impersonation chat. */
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
