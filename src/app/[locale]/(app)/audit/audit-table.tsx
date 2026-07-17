"use client";

import { useFormatter, useTranslations } from "next-intl";
import type { ColumnDef } from "@tanstack/react-table";

import { ActorLabel } from "@/components/ui/actor-label";
import { Badge } from "@/components/ui/badge";
import { DataTable } from "@/components/ui/data-table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { ServiceRef } from "@/lib/services/relations";
import { AuditRowActions } from "./audit-event-dialog";

export type AuditTableRow = {
  id: string;
  seq: string;
  ts: string;
  action: string;
  actorKind: string;
  actorRef: string | null;
  /** Resolved display name for the actor (operator / api-key), else null. */
  actorName: string | null;
  /** True when the actor is the signed-in operator viewing the log. */
  actorIsSelf: boolean;
  sessionRef: string | null;
  targetType: string | null;
  targetId: string | null;
  /** Humanized target-type label, e.g. "MCP server" / "Webbkälla". */
  targetTypeLabel: string | null;
  /** Resolved display name for the target (mcp_server / collection), else null. */
  targetName: string | null;
  /** In-app resource link for the target, or null when none exists. */
  targetHref: string | null;
  /** In-app resource link for the actor (operator user / api keys), or null. */
  actorHref: string | null;
  toolName: string | null;
  result: "ok" | "error";
  errorMessage: string | null;
  latencyMs: number | null;
  sourceIp: string | null;
  /** Browser deep-link to the Langfuse trace, or null when unavailable. */
  traceUrl: string | null;
  /** Owning service when the ACTOR is an api-key that serves a service channel. */
  actorService: ServiceRef | null;
  /** Owning service when the TARGET is an api-key that serves a service channel. */
  targetService: ServiceRef | null;
};

export function AuditTable({ rows }: { rows: AuditTableRow[] }) {
  const t = useTranslations("Audit");
  const tCommon = useTranslations("Common");
  const format = useFormatter();

  // Deliberately lean: the scannable essentials only. Session, source IP,
  // latency, target server, trace, and the error detail move into the per-row
  // "Show event" modal (see AuditRowActions).
  const columns: ColumnDef<AuditTableRow>[] = [
    {
      id: "ts",
      header: t("columns.time"),
      cell: ({ row }) => (
        <span className="text-muted-foreground font-mono text-[11px] whitespace-nowrap">
          {format.dateTime(new Date(row.original.ts), { dateStyle: "short", timeStyle: "medium" })}
        </span>
      ),
      meta: { width: "w-44" },
    },
    {
      id: "action",
      header: t("columns.action"),
      cell: ({ row }) => (
        <div className="grid min-w-0 gap-1">
          <span className="text-foreground font-mono text-[12px]">{row.original.action}</span>
          {row.original.toolName ? (
            <span className="text-muted-foreground truncate font-mono text-[11px]">
              {row.original.toolName}
            </span>
          ) : null}
        </div>
      ),
      meta: { width: "w-64", truncate: true },
    },
    {
      id: "actor",
      header: t("columns.actor"),
      cell: ({ row }) => (
        <ActorLabel
          actor={{
            kind: row.original.actorKind,
            ref: row.original.actorRef,
            name: row.original.actorName,
            href: row.original.actorHref,
          }}
          kindLabel={t(`actorKind.${row.original.actorKind}`)}
          isSelf={row.original.actorIsSelf}
          showLink
        />
      ),
      meta: { width: "w-64", truncate: true },
    },
    {
      id: "result",
      header: t("columns.result"),
      cell: ({ row }) => {
        const ok = row.original.result === "ok";
        const badge = (
          <Badge variant={ok ? "secondary" : "destructive"} className="w-fit">
            {t(`result.${row.original.result}`)}
          </Badge>
        );
        if (ok || !row.original.errorMessage) return badge;
        return (
          <Tooltip>
            <TooltipTrigger render={badge} />
            <TooltipContent className="max-w-sm font-mono text-[11px]">
              {row.original.errorMessage}
            </TooltipContent>
          </Tooltip>
        );
      },
      meta: { width: "w-28" },
    },
    {
      id: "actions",
      header: () => <span className="sr-only">{tCommon("actions")}</span>,
      cell: ({ row }) => <AuditRowActions row={row.original} />,
      meta: { width: "w-12", align: "right" },
    },
  ];

  return <DataTable columns={columns} data={rows} getRowId={(r) => r.id} aria-label={t("title")} />;
}
