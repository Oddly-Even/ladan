import type { Metadata } from "next";
import { ArrowRight, Boxes, PlugZap, TerminalSquare } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { requireCan } from "@/lib/auth/authz";
import { listConnections as listEneoConnections } from "@/lib/eneo/connection";
import { listConnections as listOpenWebUiConnections } from "@/lib/openwebui/connection";
import { Link } from "@/i18n/navigation";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { StatusBadge } from "@/components/ui/status-badge";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("IntegrationsHub");
  return { title: t("metaTitle") };
}

/**
 * The /integrations index — the destination every "Koppla en chatt" affordance
 * (wizard steg 6, Översikt's kedjeremsa, the Leveranser tomvy, the provision
 * panel) points at. One card per way knowledge reaches a tool: the configured
 * chat integrations (vendor pairing pages) and the direct MCP-client path,
 * which needs no pairing — a delivery's endpoint URL + key is enough.
 */
export default async function IntegrationsHubPage() {
  await requireCan("manage", "McpServer");
  const [t, eneo, openwebui] = await Promise.all([
    getTranslations("IntegrationsHub"),
    listEneoConnections(),
    listOpenWebUiConnections(),
  ]);

  const rows = [
    {
      key: "eneo",
      href: "/integrations/eneo",
      icon: <Boxes className="text-muted-foreground size-4" strokeWidth={1.5} aria-hidden />,
      name: "Eneo",
      description: t("eneoDescription"),
      connections: eneo.length,
    },
    {
      key: "openwebui",
      href: "/integrations/openwebui",
      icon: <PlugZap className="text-muted-foreground size-4" strokeWidth={1.5} aria-hidden />,
      name: "OpenWebUI",
      description: t("openwebuiDescription"),
      connections: openwebui.length,
    },
  ];

  return (
    <div className="grid gap-6">
      <PageHeader title={t("title")} subtitle={t("subtitle")} />

      <div className="grid gap-3">
        {rows.map((row) => (
          <Card key={row.key} className="flex-row items-center justify-between gap-4 px-5 py-4">
            <div className="flex min-w-0 items-center gap-3.5">
              <div className="bg-surface-2 border-border-subtle flex size-9 shrink-0 items-center justify-center rounded-lg border">
                {row.icon}
              </div>
              <div className="grid min-w-0 gap-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[14px] font-medium tracking-[-0.005em]">{row.name}</span>
                  {row.connections > 0 ? (
                    <StatusBadge tone="positive">
                      {t("connected", { count: row.connections })}
                    </StatusBadge>
                  ) : (
                    <StatusBadge tone="neutral" indicator="none">
                      {t("notConfigured")}
                    </StatusBadge>
                  )}
                </div>
                <p className="text-muted-foreground truncate text-[12.5px]">{row.description}</p>
              </div>
            </div>
            <Link
              href={row.href}
              className="text-brand inline-flex shrink-0 items-center gap-1 text-[13px] font-medium underline-offset-4 hover:underline"
            >
              {row.connections > 0 ? t("manage") : t("connect")}
              <ArrowRight className="size-3.5" aria-hidden />
            </Link>
          </Card>
        ))}

        <Card className="flex-row items-center justify-between gap-4 px-5 py-4">
          <div className="flex min-w-0 items-center gap-3.5">
            <div className="bg-surface-2 border-border-subtle flex size-9 shrink-0 items-center justify-center rounded-lg border">
              <TerminalSquare
                className="text-muted-foreground size-4"
                strokeWidth={1.5}
                aria-hidden
              />
            </div>
            <div className="grid min-w-0 gap-0.5">
              <span className="text-[14px] font-medium tracking-[-0.005em]">{t("mcpTitle")}</span>
              <p className="text-muted-foreground truncate text-[12.5px]">{t("mcpDescription")}</p>
            </div>
          </div>
          <Link
            href="/api-keys"
            className="text-brand inline-flex shrink-0 items-center gap-1 text-[13px] font-medium underline-offset-4 hover:underline"
          >
            {t("mcpLink")}
            <ArrowRight className="size-3.5" aria-hidden />
          </Link>
        </Card>
      </div>
    </div>
  );
}
