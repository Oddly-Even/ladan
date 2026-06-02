"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { AlertTriangle, ChevronDown, Pencil, Search } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Link } from "@/i18n/navigation";
import { AuthModeBadge } from "../../auth-mode-badge";
import { UnifiedServerDialog, type MemberCandidate } from "../../_components/unified-server-dialog";
import type { AuthMode } from "../../_components/auth-section";

export type UnifiedMemberView = {
  serverId: string;
  prefix: string;
  name: string;
  slug: string;
  authMode: AuthMode;
  toolNames: string[];
  /** Member was deleted or is itself unified — its tools are skipped at runtime. */
  missing: boolean;
};

export function UnifiedConfigPanel({
  serverSlug,
  serverName,
  members,
  discovery,
  candidates,
}: {
  serverSlug: string;
  serverName: string;
  members: UnifiedMemberView[];
  discovery: { enabled: boolean; pinned: string[] } | null;
  candidates: MemberCandidate[];
}) {
  const t = useTranslations("McpServers.unified");
  const tCommon = useTranslations("Common");
  const [editOpen, setEditOpen] = useState(false);

  return (
    <section className="mt-8 grid gap-4">
      <div className="flex items-center justify-between gap-3">
        <div className="grid gap-1">
          <h2 className="text-base font-medium tracking-[-0.01em]">{t("panelTitle")}</h2>
          <p className="text-muted-foreground text-[11px]">{t("panelSubtitle")}</p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={() => setEditOpen(true)}>
          <Pencil className="size-3.5" />
          {t("editMembers")}
        </Button>
      </div>

      <ul className="border-border bg-card divide-border divide-y overflow-hidden rounded-lg border">
        {members.map((m) => (
          <li key={m.serverId} className="grid gap-2 px-4 py-3">
            <div className="flex flex-wrap items-center gap-2">
              {m.missing ? (
                <span className="text-destructive inline-flex items-center gap-1 text-sm font-medium">
                  <AlertTriangle className="size-3.5" />
                  {m.name}
                </span>
              ) : (
                <Link
                  href={`/mcp-servers/${m.slug}`}
                  className="hover:text-brand text-sm font-medium hover:underline"
                >
                  {m.name}
                </Link>
              )}
              <code className="text-muted-foreground font-mono text-[11px]">{m.prefix}</code>
              {!m.missing ? <AuthModeBadge mode={m.authMode} /> : null}
            </div>
            {m.missing ? (
              <p className="text-destructive text-[11px]">{t("memberMissing")}</p>
            ) : m.toolNames.length > 0 ? (
              <Collapsible>
                <CollapsibleTrigger className="text-muted-foreground hover:text-foreground inline-flex w-fit items-center gap-1 text-[11px] transition-colors [&[data-panel-open]>svg]:rotate-180">
                  <ChevronDown className="size-3.5 transition-transform" />
                  {t("toolCount", { count: m.toolNames.length })}
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <div className="flex flex-wrap items-center gap-1 pt-2">
                    {m.toolNames.map((base) => (
                      <Badge
                        key={base}
                        variant="soft"
                        className="font-mono text-[10px] font-normal"
                      >
                        {m.prefix}__{base}
                      </Badge>
                    ))}
                  </div>
                </CollapsibleContent>
              </Collapsible>
            ) : (
              <span className="text-muted-foreground text-[11px] italic">{t("noTools")}</span>
            )}
          </li>
        ))}
      </ul>

      <div className="border-border bg-card grid gap-2 rounded-lg border p-4">
        <div className="flex items-center gap-2">
          <Search className="text-muted-foreground size-4" />
          <span className="text-sm font-medium">{t("discoveryPanelTitle")}</span>
          <Badge variant={discovery?.enabled ? "default" : "soft"} className="text-[10px]">
            {discovery?.enabled ? t("discoveryOn") : t("discoveryOff")}
          </Badge>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="ml-auto"
            onClick={() => setEditOpen(true)}
          >
            <Pencil className="size-3.5" />
            {tCommon("edit")}
          </Button>
        </div>
        <p className="text-muted-foreground text-[11px] leading-relaxed">{t("discoveryHelp")}</p>
        {discovery?.enabled && discovery.pinned.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1">
            <span className="text-muted-foreground mr-1 text-[11px]">{t("pinnedLabel")}:</span>
            {discovery.pinned.map((p) => (
              <Badge key={p} variant="soft" className="font-mono text-[10px] font-normal">
                {p}
              </Badge>
            ))}
          </div>
        ) : null}
      </div>

      <UnifiedServerDialog
        open={editOpen}
        onOpenChange={setEditOpen}
        candidates={candidates}
        mode="edit"
        slug={serverSlug}
        initialName={serverName}
        initialMembers={members.map((m) => ({ serverId: m.serverId, prefix: m.prefix }))}
        initialDiscovery={discovery}
      />
    </section>
  );
}
