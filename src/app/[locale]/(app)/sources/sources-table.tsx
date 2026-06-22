"use client";

import { useTransition } from "react";
import {
  ArrowUpRight,
  FileUp,
  Globe,
  Lock,
  MoreHorizontal,
  NotebookPen,
  ShieldCheck,
  Table2,
  Webhook,
} from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import type { ColumnDef } from "@tanstack/react-table";

import { Link, useRouter } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableSelection } from "@/components/ui/data-table";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  AUTHORITY_TIERS,
  AuthorityTierBadge,
  useTierLabel,
  type AuthorityTier,
} from "@/components/authority/tier-badge";
import {
  SENSITIVITY_LEVELS,
  SensitivityBadge,
  useSensitivityLabel,
  type SensitivityLevel,
} from "@/components/confidentiality/sensitivity-badge";
import { setSourceAuthorityTierAction, setSourceSensitivityAction } from "@/app/actions/sources";

export type SourceRow = {
  id: string;
  name: string;
  slug: string;
  kind: "web" | "manual_upload" | "push" | "dataset" | "curated";
  authorityTier: AuthorityTier;
  sensitivity: SensitivityLevel;
  collectionSlug: string;
  collectionName: string;
  crawlSourceId: string | null;
  documentCount: number;
  failedDocumentCount: number;
  createdAt: string;
};

function hrefFor(source: SourceRow): string {
  if (source.kind === "web" && source.crawlSourceId) return `/crawls/${source.crawlSourceId}`;
  if (source.kind === "curated") return `/sources/curated/${source.id}`;
  return `/collections/${source.collectionSlug}`;
}

function KindBadge({ kind, label }: { kind: SourceRow["kind"]; label: string }) {
  const Icon =
    kind === "web"
      ? Globe
      : kind === "push"
        ? Webhook
        : kind === "dataset"
          ? Table2
          : kind === "curated"
            ? NotebookPen
            : FileUp;
  return (
    <Badge variant="secondary" className="gap-1.5">
      <Icon className="size-3" strokeWidth={1.75} />
      {label}
    </Badge>
  );
}

export function SourcesTable({
  rows,
  selection,
}: {
  rows: SourceRow[];
  selection?: DataTableSelection<SourceRow>;
}) {
  const t = useTranslations("Sources.overview");
  const tAuthority = useTranslations("Authority");
  const tConfidentiality = useTranslations("Confidentiality");
  const tierLabel = useTierLabel();
  const sensitivityLabel = useSensitivityLabel();
  const format = useFormatter();
  const router = useRouter();
  const [, startTransition] = useTransition();

  const setTier = (source: SourceRow, tier: AuthorityTier) => {
    if (tier === source.authorityTier) return;
    startTransition(async () => {
      await setSourceAuthorityTierAction(source.id, tier, source.collectionSlug);
      router.refresh();
    });
  };

  const setSensitivity = (source: SourceRow, level: SensitivityLevel) => {
    if (level === source.sensitivity) return;
    startTransition(async () => {
      await setSourceSensitivityAction(source.id, level, source.collectionSlug);
      router.refresh();
    });
  };

  const columns: ColumnDef<SourceRow>[] = [
    {
      id: "source",
      header: t("columns.source"),
      cell: ({ row }) => {
        const source = row.original;
        return (
          <div className="grid min-w-0 gap-1">
            <Link
              href={hrefFor(source)}
              title={source.name}
              className="text-foreground hover:text-brand truncate text-sm font-medium underline-offset-4 hover:underline"
            >
              {source.name}
            </Link>
            <span className="text-muted-foreground truncate font-mono text-[11px]">
              {source.slug}
            </span>
          </div>
        );
      },
      meta: { truncate: true, minWidth: "min-w-[14rem]" },
    },
    {
      id: "kind",
      header: t("columns.kind"),
      cell: ({ row }) => (
        <KindBadge kind={row.original.kind} label={t(`kind.${row.original.kind}`)} />
      ),
      meta: { width: "w-44", hideBelow: "md" },
    },
    {
      id: "authority",
      header: tAuthority("column"),
      cell: ({ row }) => <AuthorityTierBadge tier={row.original.authorityTier} />,
      meta: { width: "w-44", hideBelow: "lg" },
    },
    {
      id: "sensitivity",
      header: tConfidentiality("column"),
      cell: ({ row }) => <SensitivityBadge level={row.original.sensitivity} />,
      meta: { width: "w-44", hideBelow: "lg" },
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
      meta: { width: "w-52", truncate: true, hideBelow: "lg" },
    },
    {
      id: "documents",
      header: t("columns.documents"),
      cell: ({ row }) => (
        <span className="font-mono text-[12px]">
          {format.number(row.original.documentCount)}
          {row.original.failedDocumentCount > 0 ? (
            <span className="text-warning ml-2">
              {t("failedCount", { count: row.original.failedDocumentCount })}
            </span>
          ) : null}
        </span>
      ),
      meta: { width: "w-28", hideBelow: "sm" },
    },
    {
      id: "created",
      header: t("columns.created"),
      cell: ({ row }) => (
        <span className="text-muted-foreground text-[12px]">
          {format.dateTime(new Date(row.original.createdAt), { dateStyle: "medium" })}
        </span>
      ),
      meta: { width: "w-36", hideBelow: "lg" },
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
            <DropdownMenuItem render={<Link href={hrefFor(row.original)} />}>
              <ArrowUpRight />
              {t("goToSource")}
            </DropdownMenuItem>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <ShieldCheck />
                {tAuthority("setTier")}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <DropdownMenuRadioGroup
                  value={row.original.authorityTier}
                  onValueChange={(v) => setTier(row.original, v as AuthorityTier)}
                >
                  {[...AUTHORITY_TIERS].reverse().map((tier) => (
                    <DropdownMenuRadioItem key={tier} value={tier}>
                      {tierLabel(tier)}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <Lock />
                {tConfidentiality("setLevel")}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <DropdownMenuRadioGroup
                  value={row.original.sensitivity}
                  onValueChange={(v) => setSensitivity(row.original, v as SensitivityLevel)}
                >
                  {[...SENSITIVITY_LEVELS].reverse().map((level) => (
                    <DropdownMenuRadioItem key={level} value={level}>
                      {sensitivityLabel(level)}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          </DropdownMenuContent>
        </DropdownMenu>
      ),
      meta: { width: "w-12", align: "right" },
    },
  ];

  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(r) => r.id}
      selection={selection}
      aria-label={t("title")}
    />
  );
}
