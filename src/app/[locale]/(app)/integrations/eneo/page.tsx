import type { Metadata } from "next";
import { Boxes, ArrowUpRight } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { requireCan } from "@/lib/auth/authz";
import { listConnections } from "@/lib/eneo/connection";
import { defaultEneoServerName } from "@/lib/eneo/naming";
import { apiKeySteeringPromptAction } from "@/app/actions/api-key-playground";
import { listEneoProvisioningKeysCommand } from "@/lib/commands/eneo";
import { authzFromSession } from "@/lib/auth/authz";
import { loadConfig } from "@/lib/config";
import { listMcpServers, listToolKindsForMcpServer } from "@/lib/mcp/mcp-servers";
import { isSessionScopedToolKind } from "@/lib/mcp/tools/capabilities";
import { Link } from "@/i18n/navigation";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { ApiKeySteeringPromptPanel } from "../../api-keys/[id]/_components/api-key-steering-prompt-panel";
import { ConnectionDialog } from "./_components/connection-dialog";
import { DeleteConnectionButton } from "./_components/delete-connection-button";
import { PairConnectionButton, type PairableServer } from "./_components/pair-connection-button";
import { ProvisioningKeyCard } from "./_components/provisioning-key-card";
import { CompatibilityCard } from "./_components/compatibility-card";

export const dynamic = "force-dynamic";

const MANAGEMENT_SLUG = "management";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Eneo.page");
  return { title: t("metaTitle") };
}

export default async function EneoIntegrationPage() {
  await requireCan("manage", "McpServer");
  const t = await getTranslations("Eneo.page");
  const authz = await authzFromSession();
  const [connections, servers, provisioningKeys] = await Promise.all([
    listConnections(),
    listMcpServers(),
    listEneoProvisioningKeysCommand(authz),
  ]);
  const providerUrl = loadConfig().PUBLIC_BASE_URL.replace(/\/+$/, "");

  // Per paired connection, the assistant steering prompt for its callback key —
  // the restricted-scope grant that defines exactly what that pairing exposes.
  // Operator pastes it into the Eneo assistant (Eneo's API can't be configured
  // for it). Computed up front because the card maps synchronously below.
  const steeringByConnection = new Map<string, string>();
  await Promise.all(
    connections.map(async (c) => {
      if (c.eneoConfig == null || c.callbackApiKeyId == null) return;
      steeringByConnection.set(c.id, await apiKeySteeringPromptAction(c.callbackApiKeyId));
    }),
  );

  // Servers the operator can register into Eneo. Eneo authenticates with a
  // static bearer (the callback api_key), so oauth-mode servers are excluded;
  // grounding is deployment metadata; openwebui-models is Ladan's control plane
  // for OpenWebUI's own admin API — neither is a useful tool surface in Eneo.
  const pairableServers: PairableServer[] = await Promise.all(
    servers
      .filter(
        (s) =>
          s.authMode !== "oauth" &&
          s.templateId !== "grounding" &&
          s.templateId !== "openwebui-models",
      )
      .map(async (s) => ({
        id: s.id,
        name: s.name,
        slug: s.slug,
        defaultName: defaultEneoServerName(s.name),
        isManagement: s.slug === MANAGEMENT_SLUG,
        // Session-scoped file tools need the client to stage or hand over
        // files, which a released Eneo can't do yet — the dialog warns.
        hasFileWorkbenchTools: (await listToolKindsForMcpServer(s)).some(isSessionScopedToolKind),
      })),
  );
  const defaultNameByServerId = new Map(pairableServers.map((s) => [s.id, s.defaultName]));

  // The display name a registered server has in Eneo: the persisted name, else
  // the default (pre-name rows / a server no longer in the pairable list).
  const eneoNameOf = (e: { ladanServerId: string; slug: string; name?: string }): string =>
    e.name ?? defaultNameByServerId.get(e.ladanServerId) ?? defaultEneoServerName(e.slug);

  return (
    <div className="grid gap-5">
      {/* "Ny anslutning" lives in the empty state until a connection exists —
          one CTA per state, so it never competes with the provider card's
          "Skapa nyckel" (an independent, experimental flow further down). */}
      <PageHeader
        title={t("title")}
        subtitle={t("subtitle")}
        action={connections.length > 0 ? <ConnectionDialog /> : undefined}
      />

      {connections.length === 0 ? (
        <EmptyState
          icon={<Boxes className="size-5" strokeWidth={1.5} />}
          title={t("emptyTitle")}
          description={t("emptyDescription")}
          primaryAction={<ConnectionDialog />}
        />
      ) : (
        <div className="grid gap-5">
          {connections.map((c) => {
            const exposed = c.eneoConfig?.exposed ?? [];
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
                      <span>{t("keyPreview", { preview: c.serviceKeyPreview })}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <PairConnectionButton
                      connectionId={c.id}
                      paired={c.eneoConfig != null}
                      pairedCount={exposed.length}
                      servers={pairableServers}
                      exposed={exposed.map((e) => ({
                        serverId: e.ladanServerId,
                        name: eneoNameOf(e),
                      }))}
                    />
                    <ConnectionDialog
                      connection={{
                        id: c.id,
                        label: c.label,
                        baseUrl: c.baseUrl,
                        serviceKeyPreview: c.serviceKeyPreview,
                      }}
                    />
                    <DeleteConnectionButton
                      id={c.id}
                      label={c.label}
                      paired={c.eneoConfig != null}
                    />
                  </div>
                </CardHeader>
                <CardContent className="flex flex-col gap-3 py-4">
                  <div className="text-muted-foreground text-[11px] font-medium tracking-wide uppercase">
                    {t("serversSectionTitle")}
                  </div>
                  {exposed.length === 0 ? (
                    <p className="text-muted-foreground text-[12px]">{t("noServers")}</p>
                  ) : (
                    <div className="flex flex-col gap-2">
                      {exposed.map((s) => (
                        <Link
                          key={s.eneoMcpServerId}
                          href={`/mcp-servers/${s.slug}`}
                          className="border-border hover:bg-surface-sunken flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-[13px]"
                        >
                          <span className="flex items-center gap-2">
                            <span className="font-medium">{eneoNameOf(s)}</span>
                            <Badge variant="soft" className="font-mono text-[10px]">
                              /mcp/{s.slug}
                            </Badge>
                          </span>
                          <ArrowUpRight className="text-muted-foreground size-4" />
                        </Link>
                      ))}
                    </div>
                  )}
                  {steeringByConnection.has(c.id) ? (
                    <ApiKeySteeringPromptPanel prompt={steeringByConnection.get(c.id)!} />
                  ) : null}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <ProvisioningKeyCard
        providerUrl={providerUrl}
        keys={provisioningKeys.map((k) => ({
          id: k.id,
          name: k.name,
          tokenPreview: k.tokenPreview,
          createdAt: k.createdAt.toISOString(),
        }))}
      />

      <CompatibilityCard />
    </div>
  );
}
