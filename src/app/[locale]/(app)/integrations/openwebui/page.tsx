import type { Metadata } from "next";
import { PlugZap, ArrowUpRight } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { requireCan, authzFromSession } from "@/lib/auth/authz";
import { listConnections } from "@/lib/openwebui/connection";
import { listMcpServers, mcpEndpointFor } from "@/lib/mcp/mcp-servers";
import { listApiKeys } from "@/lib/auth/api-keys";
import { listBindingsForConnection } from "@/lib/grants/target-bindings";
import { getProvisionDriftCommand } from "@/lib/commands/provisioning";
import { Link } from "@/i18n/navigation";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { ConnectionDialog } from "./_components/connection-dialog";
import { DeleteConnectionButton } from "./_components/delete-connection-button";
import { ConnectServerButton } from "./_components/connect-server-button";
import { PairConnectionButton } from "./_components/pair-connection-button";
import { SetupWizard } from "./_components/setup-wizard";
import { ProvisionedGrants, type ProvisionedRow } from "../_components/provisioned-grants";

export const dynamic = "force-dynamic";

const TEMPLATE_ID = "openwebui-models";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("OpenWebUI.page");
  return { title: t("metaTitle") };
}

export default async function OpenWebUiIntegrationPage() {
  await requireCan("manage", "McpServer");
  const t = await getTranslations("OpenWebUI.page");
  const [connections, servers] = await Promise.all([listConnections(), listMcpServers()]);

  // Map each connection to the MCP servers that reference it (template + param).
  const serversByConnection = new Map<string, { slug: string; name: string }[]>();
  for (const s of servers) {
    if (s.templateId !== TEMPLATE_ID) continue;
    const connId = (s.parameterValues as { connection_id?: unknown } | null)?.connection_id;
    if (typeof connId !== "string") continue;
    const list = serversByConnection.get(connId) ?? [];
    list.push({ slug: s.slug, name: s.name });
    serversByConnection.set(connId, list);
  }

  // Servers the operator can expose to OpenWebUI as tool servers. oauth-mode
  // slugs can't use the static-bearer tool-server surface; the openwebui-models
  // admin servers are this connection's *control plane for OpenWebUI itself*, so
  // exposing them back into OpenWebUI is recursive — both are excluded.
  const pairableServers = servers
    .filter((s) => s.authMode !== "oauth" && s.templateId !== TEMPLATE_ID)
    .map((s) => ({ id: s.id, name: s.name, slug: s.slug }));

  // Provisioned models per connection (DB-recorded): each grant bound to an
  // OpenWebUI model, with its drift status. Resolve the grant name + endpoint
  // labels from already-loaded maps; the drift check is a local fingerprint
  // recompute (no downstream call), run in parallel per binding.
  const authz = await authzFromSession();
  const grantById = new Map(
    (await listApiKeys()).map((k) => [k.id, { name: k.name, revoked: k.revokedAt != null }]),
  );
  const endpointByUrl = new Map(
    servers.map((s) => [mcpEndpointFor(s.slug), { slug: s.slug, name: s.name }]),
  );
  const provisionedByConnection = new Map<string, ProvisionedRow[]>();
  await Promise.all(
    connections.map(async (c) => {
      const bindings = (await listBindingsForConnection(c.id)).filter(
        (b) => b.targetType === "openwebui",
      );
      const rows = await Promise.all(
        bindings.map(async (b): Promise<ProvisionedRow> => {
          const drift = await getProvisionDriftCommand(authz, b.apiKeyId);
          const grant = grantById.get(b.apiKeyId);
          return {
            apiKeyId: b.apiKeyId,
            grantName: grant?.name ?? b.apiKeyId,
            grantRevoked: grant?.revoked ?? false,
            stale: drift.stale,
            primaryLabel: b.targetRef,
            primaryBadge: b.modelCreated ? t("createdBadge") : undefined,
            endpoints: b.toolServerUrls
              .map((u) => endpointByUrl.get(u))
              .filter((e): e is { slug: string; name: string } => e != null),
          };
        }),
      );
      provisionedByConnection.set(c.id, rows);
    }),
  );

  return (
    <div>
      <PageHeader
        title={t("title")}
        subtitle={t("subtitle")}
        action={
          <div className="flex items-center gap-2">
            <Link
              href="/integrations/openwebui/content"
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              {t("editContent")}
            </Link>
            <SetupWizard pairableServers={pairableServers} />
          </div>
        }
      />

      {connections.length === 0 ? (
        <EmptyState
          icon={<PlugZap className="size-5" strokeWidth={1.5} />}
          title={t("emptyTitle")}
          description={t("emptyDescription")}
          primaryAction={<SetupWizard pairableServers={pairableServers} />}
        />
      ) : (
        <div className="grid gap-5">
          {connections.map((c) => {
            const linkedServers = serversByConnection.get(c.id) ?? [];
            return (
              <Card key={c.id} className="gap-0 py-0">
                <CardHeader className="border-border bg-surface-sunken relative flex flex-row items-center justify-between gap-3 rounded-t-xl border-b py-4">
                  <span
                    aria-hidden
                    className="bg-brand absolute top-3 bottom-3 left-0 w-[2px] rounded-full"
                  />
                  <div className="grid min-w-0 gap-1 pl-2">
                    <span className="text-[14px] font-medium tracking-[-0.005em]">{c.label}</span>
                    <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11px]">
                      <span className="truncate">{c.baseUrl}</span>
                      <span aria-hidden>·</span>
                      <span>{t("tokenPreview", { preview: c.adminTokenPreview })}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <PairConnectionButton
                      connectionId={c.id}
                      paired={c.owuiConfig != null}
                      pairedCount={c.owuiConfig?.toolServerUrls.length ?? 0}
                      servers={pairableServers}
                      unreachableCount={c.owuiConfig?.unreachableToolServers?.length ?? 0}
                      pairedExtras={{
                        prompts: (c.owuiConfig?.providedPromptCommands?.length ?? 0) > 0,
                        banner: c.owuiConfig?.bannerId != null,
                      }}
                    />
                    <ConnectionDialog
                      connection={{
                        id: c.id,
                        label: c.label,
                        baseUrl: c.baseUrl,
                        adminTokenPreview: c.adminTokenPreview,
                      }}
                    />
                    <DeleteConnectionButton
                      id={c.id}
                      label={c.label}
                      endpoints={linkedServers}
                      paired={c.owuiConfig != null}
                    />
                  </div>
                </CardHeader>
                <CardContent className="flex flex-col gap-5 py-4">
                  <ProvisionedGrants
                    title={t("provisionedSectionTitle")}
                    emptyText={t("noProvisioned")}
                    primaryHeader={t("modelHeader")}
                    grantHeader={t("grantLabel")}
                    rows={provisionedByConnection.get(c.id) ?? []}
                  />
                  <div className="text-muted-foreground text-[11px] font-medium tracking-wide uppercase">
                    {t("serversSectionTitle")}
                  </div>
                  {linkedServers.length === 0 ? (
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <p className="text-muted-foreground text-[12px]">{t("noServers")}</p>
                      <ConnectServerButton connectionId={c.id} connectionLabel={c.label} />
                    </div>
                  ) : (
                    <div className="flex flex-col gap-2">
                      {linkedServers.map((s) => (
                        <Link
                          key={s.slug}
                          href={`/mcp-servers/${s.slug}`}
                          className="border-border hover:bg-surface-sunken flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-[13px]"
                        >
                          <span className="flex items-center gap-2">
                            <span className="font-medium">{s.name}</span>
                            <Badge variant="soft" className="font-mono text-[10px]">
                              /mcp/{s.slug}
                            </Badge>
                          </span>
                          <ArrowUpRight className="text-muted-foreground size-4" />
                        </Link>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
