"use client";

/**
 * The service registry table — Zone 2 of /services. Cards answer "what needs
 * me?" for the handful in `attention`; this answers "where is the one I'm
 * looking for?" across the whole estate. The service NAME is the row link (not
 * a stretched-row overlay), so every link has a distinct accessible name and
 * text selection inside a row still works.
 */
import { Library, Users } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import type { ColumnDef } from "@tanstack/react-table";

import { Link } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { DataTable } from "@/components/ui/data-table";
import { StatusBadge } from "@/components/ui/status-badge";
import type { StatusTone } from "@/components/ui/status-badge";
import type { CandidateChannel } from "@/lib/services/candidates";
import type { ServiceChannelMode } from "@/lib/schemas/service";
import type { RegistryState } from "./registry";
import { ChannelIcon } from "./channel-meta";

export type ServiceTableRow = {
  id: string;
  slug: string;
  name: string;
  purpose: string | null;
  audience: string | null;
  state: RegistryState;
  tone: StatusTone;
  /** Where the row's name link goes — resolved server-side per RBAC + state. */
  href: string;
  collections: { collectionId: string; slug: string; name: string }[];
  channels: {
    id: string;
    label: string;
    channel: CandidateChannel | null;
    mode: ServiceChannelMode;
  }[];
  tags: { id: string; label: string }[];
  /** null ⇔ query tracking is off (an explicit state, not zero). */
  queries7d: number | null;
  /** Group heading this row belongs under; null when grouping is off. */
  group: string | null;
};

export function ServicesTable({ rows }: { rows: ServiceTableRow[] }) {
  const t = useTranslations("Services");
  const tCol = useTranslations("Services.table.columns");
  const format = useFormatter();

  const columns: ColumnDef<ServiceTableRow>[] = [
    {
      id: "name",
      header: tCol("name"),
      cell: ({ row }) => {
        const s = row.original;
        return (
          <div className="grid min-w-0 gap-1">
            <span className="flex min-w-0 items-center gap-2">
              <Link
                href={s.href}
                title={s.name}
                className="text-foreground hover:text-brand block truncate text-sm font-medium underline-offset-4 hover:underline"
              >
                {s.name}
              </Link>
              <StatusBadge tone={s.tone} className="shrink-0">
                {t(`detail.readiness.${s.state}`)}
              </StatusBadge>
            </span>
            {s.purpose ? (
              <span className="text-muted-foreground truncate text-[12px]" title={s.purpose}>
                {s.purpose}
              </span>
            ) : (
              <span className="text-faint truncate text-[12px]">{t("detail.meta.noPurpose")}</span>
            )}
          </div>
        );
      },
      meta: { truncate: true, minWidth: "min-w-[15rem]" },
    },
    {
      id: "knowledge",
      header: tCol("knowledge"),
      cell: ({ row }) => {
        const { collections } = row.original;
        if (collections.length === 0) {
          // The card's "Ingen kunskap kopplad ännu" is written for a card's
          // width; in a cell it just truncates. The table gets its own terse
          // absence copy, matching "Ingen kanal" / "Ingen angiven".
          return <span className="text-faint text-[12px]">{t("table.noKnowledge")}</span>;
        }
        return (
          <span
            className="flex min-w-0 items-center gap-1.5"
            title={collections.map((c) => c.name).join(", ")}
          >
            <Library
              className="text-muted-foreground size-3.5 shrink-0"
              strokeWidth={1.75}
              aria-hidden
            />
            <span className="truncate text-[12px]">
              {collections.length === 1
                ? collections[0]!.name
                : t("table.knowledgeCount", { count: collections.length })}
            </span>
          </span>
        );
      },
      meta: { width: "w-[11rem]", truncate: true, hideBelow: "lg" },
    },
    {
      id: "channels",
      header: tCol("channels"),
      cell: ({ row }) => {
        const { channels } = row.original;
        if (channels.length === 0) {
          return <span className="text-faint text-[12px]">{t("table.noChannels")}</span>;
        }
        return (
          <span
            className="flex min-w-0 items-center gap-1.5"
            title={channels.map((c) => c.label).join(", ")}
          >
            <span className="flex shrink-0 items-center gap-1">
              {channels.slice(0, 3).map((c) => (
                <ChannelIcon key={c.id} channel={c.channel} mode={c.mode} />
              ))}
            </span>
            {channels.length > 1 ? (
              <span className="text-muted-foreground shrink-0 font-mono text-[11px] tabular-nums">
                {format.number(channels.length)}
              </span>
            ) : (
              <span className="truncate text-[12px]">{channels[0]!.label}</span>
            )}
          </span>
        );
      },
      meta: { width: "w-[10rem]", truncate: true, hideBelow: "lg" },
    },
    {
      id: "audience",
      header: tCol("audience"),
      cell: ({ row }) => {
        const { audience } = row.original;
        if (!audience)
          return <span className="text-faint text-[12px]">{t("table.noAudience")}</span>;
        return (
          <span className="flex min-w-0 items-center gap-1.5" title={audience}>
            <Users
              className="text-muted-foreground size-3.5 shrink-0"
              strokeWidth={1.75}
              aria-hidden
            />
            <span className="truncate text-[12px]">{audience}</span>
          </span>
        );
      },
      meta: { width: "w-[11rem]", truncate: true, hideBelow: "xl" },
    },
    {
      id: "tags",
      header: tCol("tags"),
      cell: ({ row }) => {
        const { tags } = row.original;
        if (tags.length === 0) return <span className="text-faint text-[12px]">—</span>;
        return (
          <span className="flex min-w-0 flex-wrap items-center gap-1">
            {tags.map((tag) => (
              <Badge
                key={tag.id}
                variant="outline"
                className="border-tag/25 bg-tag-muted text-tag h-4 shrink-0 px-1.5 font-mono text-[10px] font-medium"
              >
                {tag.label}
              </Badge>
            ))}
          </span>
        );
      },
      meta: { width: "w-[10rem]", truncate: true, hideBelow: "xl" },
    },
    {
      id: "queries",
      header: tCol("queries7d"),
      cell: ({ row }) => {
        const { queries7d } = row.original;
        // `null` is "tracking is off", which is not the same claim as "zero
        // queries" — an em dash says we don't know rather than asserting none.
        if (queries7d === null) return <span className="text-faint text-[12px]">—</span>;
        return (
          <span className="font-mono text-[12px] tabular-nums">{format.number(queries7d)}</span>
        );
      },
      // w-24 clipped the "Frågor 7 d" header to "Frågor 7…".
      meta: { width: "w-28", align: "right", hideBelow: "md" },
    },
  ];

  // Grouping uses DataTable's own `groupHeader`: one table, full-colspan
  // section rows. Rendering a table per group repeats the column header for
  // every section and lets each table measure its own widths, so the registry
  // stops reading as one continuous list. Rows arrive pre-ordered by group
  // (`orderByGroup` server-side), which is what `groupHeader` requires.
  const sizes = groupSizes(rows);
  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(row) => row.id}
      groupHeader={(row, index) => {
        const label = row.group;
        if (label === null) return null;
        if (index > 0 && rows[index - 1]!.group === label) return null;
        return (
          <span className="flex items-center gap-2">
            <span className="text-muted-foreground font-mono text-[10.5px] tracking-[0.08em] uppercase">
              {label}
            </span>
            <span className="text-faint text-[11px] tabular-nums">
              {format.number(sizes.get(label) ?? 0)}
            </span>
          </span>
        );
      }}
    />
  );
}

function groupSizes(rows: ServiceTableRow[]): Map<string, number> {
  const sizes = new Map<string, number>();
  for (const row of rows) {
    if (row.group === null) continue;
    sizes.set(row.group, (sizes.get(row.group) ?? 0) + 1);
  }
  return sizes;
}
