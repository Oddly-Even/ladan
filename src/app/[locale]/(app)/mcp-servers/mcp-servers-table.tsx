"use client";

import { useFormatter, useTranslations } from "next-intl";
import type { ColumnDef } from "@tanstack/react-table";

import { Link } from "@/i18n/navigation";
import { ActorLabel, type ActorLabelData } from "@/components/ui/actor-label";
import { Badge } from "@/components/ui/badge";
import { DataTable, type DataTableSelection } from "@/components/ui/data-table";
import type { ResourceTagRow } from "@/lib/resource-tags";
import { resourceTagLabel } from "@/app/[locale]/(app)/_components/resource-tag-badges";
import { McpServerActions } from "./mcp-server-actions";
import { AuthModeBadge } from "./auth-mode-badge";
import { ManagementBadge } from "./management-badge";

export type McpServerTableRow = {
  slug: string;
  name: string;
  templateId: string | null;
  authMode: "api_key" | "oauth" | "none";
  requiredScopes: string[] | null;
  tags: ResourceTagRow[];
  collectionCount: number;
  toolCount: number;
  isManagement: boolean;
  /** Resolved creator (from the audit log), or null when unknown. */
  createdBy: ActorLabelData | null;
  createdByIsSelf: boolean;
};

export function McpServersTable({
  rows,
  selection,
}: {
  rows: McpServerTableRow[];
  selection?: DataTableSelection<McpServerTableRow>;
}) {
  const t = useTranslations("McpServers.list");
  const tCol = useTranslations("McpServers.columns");
  const tCard = useTranslations("McpServers.card");
  const tTags = useTranslations("ResourceTags");
  const tCommon = useTranslations("Common");
  const format = useFormatter();

  const columns: ColumnDef<McpServerTableRow>[] = [
    {
      id: "name",
      header: tCol("name"),
      cell: ({ row }) => {
        const s = row.original;
        // The management server carries a `template:management` tag that the
        // ManagementBadge already conveys — drop it to avoid a duplicate.
        const tags = s.isManagement
          ? s.tags.filter((tag) => tag.key !== "template:management")
          : s.tags;
        return (
          <div className="grid min-w-0 gap-1">
            <span className="flex min-w-0 items-center gap-2">
              <Link
                href={`/mcp-servers/${s.slug}`}
                title={s.name}
                className="text-foreground hover:text-brand block truncate text-sm font-medium underline-offset-4 hover:underline"
              >
                {s.name}
              </Link>
              {s.isManagement ? (
                <ManagementBadge label={tCard("managementBadge")} />
              ) : s.templateId ? (
                <Badge variant="soft" className="shrink-0 font-mono text-[10px]">
                  {s.templateId}
                </Badge>
              ) : null}
              {tags.map((tag) => (
                <Badge
                  key={tag.id}
                  variant="outline"
                  className="border-tag/25 bg-tag-muted text-tag h-4 shrink-0 px-1.5 font-mono text-[10px] font-medium"
                >
                  {resourceTagLabel(tag, tTags)}
                </Badge>
              ))}
            </span>
            <span className="text-muted-foreground truncate font-mono text-[11px]">{s.slug}</span>
          </div>
        );
      },
      meta: { truncate: true },
    },
    {
      id: "auth",
      header: tCol("auth"),
      cell: ({ row }) => <AuthModeBadge mode={row.original.authMode} />,
      // Widths sized so the (long, Swedish) uppercase headers fit on one line —
      // the name column has ample slack to give back, so this never crowds it.
      meta: { width: "w-36" },
    },
    {
      id: "collections",
      header: tCol("collections"),
      cell: ({ row }) => (
        <span className="text-muted-foreground font-mono text-[12px]">
          {row.original.collectionCount > 0 ? format.number(row.original.collectionCount) : "—"}
        </span>
      ),
      meta: { width: "w-40", align: "right" },
    },
    {
      id: "tools",
      header: tCol("tools"),
      cell: ({ row }) => (
        <span className="font-mono text-[12px]">{format.number(row.original.toolCount)}</span>
      ),
      meta: { width: "w-24", align: "right" },
    },
    {
      id: "createdBy",
      header: tCommon("createdBy"),
      cell: ({ row }) =>
        row.original.createdBy ? (
          <ActorLabel
            actor={row.original.createdBy}
            isSelf={row.original.createdByIsSelf}
            compact
          />
        ) : (
          <span className="text-muted-foreground text-[12px]">—</span>
        ),
      meta: { width: "w-44", truncate: true, hideBelow: "xl" },
    },
    {
      id: "actions",
      header: "",
      cell: ({ row }) => (
        <McpServerActions
          slug={row.original.slug}
          toolCount={row.original.toolCount}
          authMode={row.original.authMode}
          requiredScopes={row.original.requiredScopes}
        />
      ),
      // w-12 (not w-10) so the right-aligned icon-button trigger clears the cell
      // padding instead of painting past the table edge (the horizontal scroll).
      meta: { width: "w-12", align: "right" },
    },
  ];

  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(r) => r.slug}
      selection={selection}
      aria-label={t("header.title")}
    />
  );
}
