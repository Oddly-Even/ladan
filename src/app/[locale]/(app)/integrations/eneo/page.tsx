import type { Metadata } from "next";
import { EneoIcon } from "@/components/vendor-icons";
import { getTranslations } from "next-intl/server";

import { requireCan, authzFromSession } from "@/lib/auth/authz";
import { listConnections } from "@/lib/eneo/connection";
import { listMcpServers, mcpEndpointFor } from "@/lib/mcp/mcp-servers";
import { listApiKeys } from "@/lib/auth/api-keys";
import { listBindingsForConnection } from "@/lib/grants/target-bindings";
import { getProvisionDriftCommand } from "@/lib/commands/provisioning";
import { probeEneoConnectionCommand } from "@/lib/commands/eneo";
import { mapServicesByGrantIds } from "@/lib/services/relations";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { ConnectionDialog } from "./_components/connection-dialog";
import { DeleteConnectionButton } from "./_components/delete-connection-button";
import { CompatibilityCard } from "./_components/compatibility-card";
import { ProvisionedGrants, type ProvisionedRow } from "../_components/provisioned-grants";
import { ConnectionHealth } from "../_components/connection-health";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Eneo.page");
  return { title: t("metaTitle") };
}

export default async function EneoIntegrationPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  await requireCan("manage", "McpServer");
  const requestedNext = (await searchParams).next;
  const returnTo =
    requestedNext?.startsWith("/") && !requestedNext.startsWith("//") ? requestedNext : undefined;
  const t = await getTranslations("Eneo.page");
  const [connections, servers] = await Promise.all([listConnections(), listMcpServers()]);

  // Provisioned grants per connection (DB-recorded): each grant bound to an Eneo
  // space + optional assistant, with its drift status. Resolve grant names +
  // endpoint labels from already-loaded maps; the drift check is a local
  // fingerprint recompute (no downstream call), run in parallel per binding.
  const authz = await authzFromSession();
  const allKeys = await listApiKeys();
  const grantById = new Map(
    allKeys.map((k) => [k.id, { name: k.name, revoked: k.revokedAt != null }]),
  );
  const serviceByGrant = await mapServicesByGrantIds(allKeys.map((k) => k.id));
  const endpointByUrl = new Map(
    servers.map((s) => [mcpEndpointFor(s.slug), { slug: s.slug, name: s.name }]),
  );
  // Probe each connection's stored key while the rows load: a connection that
  // looks configured but whose key Eneo now refuses is the failure this page
  // exists to make visible, and the service builder's destination picker would
  // otherwise be the first place it shows up.
  const probeByConnection = new Map(
    await Promise.all(
      connections.map(async (c) => [c.id, await probeEneoConnectionCommand(authz, c.id)] as const),
    ),
  );
  const provisionedByConnection = new Map<string, ProvisionedRow[]>();
  await Promise.all(
    connections.map(async (c) => {
      const bindings = (await listBindingsForConnection(c.id)).filter(
        (b) => b.targetType === "eneo",
      );
      const rows = await Promise.all(
        bindings.map(async (b): Promise<ProvisionedRow> => {
          const drift = await getProvisionDriftCommand(authz, b.apiKeyId);
          const grant = grantById.get(b.apiKeyId);
          const owner = serviceByGrant.get(b.apiKeyId);
          const meta = b.targetMeta;
          return {
            apiKeyId: b.apiKeyId,
            grantName: grant?.name ?? b.apiKeyId,
            grantRevoked: grant?.revoked ?? false,
            stale: drift.stale,
            primaryLabel: meta?.spaceName ?? b.targetRef,
            primaryBadge: meta?.spaceCreated ? t("createdBadge") : undefined,
            secondaryLabel: meta?.assistantName ?? undefined,
            secondaryBadge: meta?.assistantCreated ? t("assistantCreatedBadge") : undefined,
            endpoints: b.toolServerUrls
              .map((u) => endpointByUrl.get(u))
              .filter((e): e is { slug: string; name: string } => e != null),
            service: owner
              ? { id: owner.id, slug: owner.slug, name: owner.name, archived: owner.archived }
              : null,
          };
        }),
      );
      provisionedByConnection.set(c.id, rows);
    }),
  );

  return (
    <div className="grid gap-5">
      {/* Single-tenant: one Eneo instance. The add affordance lives in the empty
          state only; once a connection exists, it's capped (no header action). */}
      <PageHeader title={t("title")} subtitle={t("subtitle")} />

      {connections.length === 0 ? (
        <EmptyState
          icon={<EneoIcon className="size-5" />}
          title={t("emptyTitle")}
          description={t("emptyDescription")}
          primaryAction={<ConnectionDialog returnTo={returnTo} />}
        />
      ) : (
        <div className="grid gap-5">
          {connections.map((c) => (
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
                  <ConnectionDialog
                    connection={{
                      id: c.id,
                      label: c.label,
                      baseUrl: c.baseUrl,
                      serviceKeyPreview: c.serviceKeyPreview,
                    }}
                  />
                  <DeleteConnectionButton id={c.id} label={c.label} />
                </div>
              </CardHeader>
              <CardContent className="grid gap-4 py-4">
                {probeByConnection.get(c.id) ? (
                  <ConnectionHealth probe={probeByConnection.get(c.id)!} vendorLabel="Eneo" />
                ) : null}
                <ProvisionedGrants
                  title={t("provisionedSectionTitle")}
                  emptyText={t("noProvisioned")}
                  primaryHeader={t("spaceHeader")}
                  secondaryHeader={t("assistantHeader")}
                  grantHeader={t("grantLabel")}
                  rows={provisionedByConnection.get(c.id) ?? []}
                />
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <CompatibilityCard />
    </div>
  );
}
