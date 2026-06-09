"use client";

import { ArrowUpRight, MoreHorizontal, Webhook } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import type { ColumnDef } from "@tanstack/react-table";

import { Link } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTable } from "@/components/ui/data-table";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export type PushSourceRow = {
  id: string;
  name: string;
  slug: string | null;
  collectionSlug: string;
  collectionName: string;
  readyCount: number;
  failedCount: number;
  paused: boolean;
  createdAt: string;
};

export function PushSourcesTable({ rows }: { rows: PushSourceRow[] }) {
  const t = useTranslations("Sources.push");
  const format = useFormatter();

  const columns: ColumnDef<PushSourceRow>[] = [
    {
      id: "source",
      header: t("columns.source"),
      cell: ({ row }) => {
        const source = row.original;
        return (
          <div className="grid min-w-0 gap-1">
            <Link
              href={`/sources/push/${source.id}`}
              title={source.name}
              className="text-foreground hover:text-brand flex items-center gap-1.5 truncate text-sm font-medium underline-offset-4 hover:underline"
            >
              <Webhook className="size-3.5 shrink-0" strokeWidth={1.75} />
              {source.name}
            </Link>
            <span className="text-muted-foreground truncate font-mono text-[11px]">
              {source.slug ?? source.id}
            </span>
          </div>
        );
      },
      meta: { truncate: true },
    },
    {
      id: "collection",
      header: t("columns.collection"),
      cell: ({ row }) => (
        <Link
          href={`/collections/${row.original.collectionSlug}`}
          title={row.original.collectionName}
          className="text-muted-foreground hover:text-foreground text-[12px] underline-offset-4 hover:underline"
        >
          {row.original.collectionName}
        </Link>
      ),
      meta: { width: "w-52", truncate: true },
    },
    {
      id: "documents",
      header: t("columns.documents"),
      cell: ({ row }) => (
        <span className="font-mono text-[12px]">
          {t("readyCount", { count: row.original.readyCount })}
          {row.original.failedCount > 0 ? (
            <span className="text-warning ml-2">
              {t("failedCount", { count: row.original.failedCount })}
            </span>
          ) : null}
        </span>
      ),
      meta: { width: "w-40" },
    },
    {
      id: "status",
      header: t("columns.status"),
      cell: ({ row }) =>
        row.original.paused ? (
          <Badge variant="secondary">{t("state.paused")}</Badge>
        ) : (
          <Badge variant="outline">{t("state.active")}</Badge>
        ),
      meta: { width: "w-28" },
    },
    {
      id: "created",
      header: t("columns.created"),
      cell: ({ row }) => (
        <span className="text-muted-foreground text-[12px]">
          {format.dateTime(new Date(row.original.createdAt), { dateStyle: "medium" })}
        </span>
      ),
      meta: { width: "w-36" },
    },
    {
      id: "actions",
      header: "",
      cell: ({ row }) => (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button variant="ghost" size="icon-sm" aria-label={t("rowActions")}>
                <MoreHorizontal />
              </Button>
            }
          />
          <DropdownMenuContent align="end">
            <DropdownMenuItem render={<Link href={`/sources/push/${row.original.id}`} />}>
              <ArrowUpRight />
              {t("open")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ),
      meta: { width: "w-10", align: "right" },
    },
  ];

  return <DataTable columns={columns} data={rows} getRowId={(r) => r.id} aria-label={t("title")} />;
}
