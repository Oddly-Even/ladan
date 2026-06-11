"use client";

import { useState, useTransition } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { useAbility } from "@casl/react";
import { ChevronRight, Info, MoreHorizontal } from "lucide-react";
import type { ColumnDef } from "@tanstack/react-table";

import { useRouter } from "@/i18n/navigation";
import type { AppAbility } from "@/lib/auth/rbac";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTable } from "@/components/ui/data-table";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { updateGapStatusAction } from "@/app/actions/insights";
import type { GapStatus } from "@/lib/analytics/gap-clusters";

export type GapClusterRowView = {
  id: string;
  status: GapStatus;
  themeLabel: string;
  suggestedAction: string;
  collectionName: string | null;
  queryCount: number;
  signalKinds: string[];
  exampleQueries: string[];
  lastSeen: string;
};

type BadgeVariant = React.ComponentProps<typeof Badge>["variant"];

// Open gaps want attention (amber); addressed are resolved (green); dismissed
// are intentionally parked (muted).
const STATUS_BADGE: Record<GapStatus, BadgeVariant> = {
  open: "warning",
  addressed: "success",
  dismissed: "secondary",
};

// Signal severity: a question that found nothing or errored is worse (red) than
// one that got a weak or poorly-grounded answer (amber).
const SIGNAL_BADGE: Record<string, BadgeVariant> = {
  zero_hit: "destructive",
  error: "destructive",
  low_score: "warning",
  low_groundedness: "warning",
};

const ALL_STATUSES: GapStatus[] = ["open", "addressed", "dismissed"];

function SignalBadges({ kinds }: { kinds: string[] }) {
  const t = useTranslations("Insights.index");
  return (
    <div className="flex flex-wrap gap-1">
      {kinds.map((k) => (
        <Badge key={k} variant={SIGNAL_BADGE[k] ?? "outline"} className="text-[10px]">
          {t(`signalKind.${k}`)}
        </Badge>
      ))}
    </div>
  );
}

function StatusBadge({ status }: { status: GapStatus }) {
  const t = useTranslations("Insights.index");
  return (
    <Badge variant={STATUS_BADGE[status]} className="text-[10px]">
      {t(`status.${status}`)}
    </Badge>
  );
}

/** A labelled section inside the detail drawer, with optional provenance hint. */
function DetailSection({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="grid gap-2">
      <div className="flex items-center gap-1.5">
        <h3 className="text-muted-foreground text-[11px] tracking-wide uppercase">{title}</h3>
        {hint ? (
          <Tooltip>
            <TooltipTrigger
              aria-label={hint}
              className="text-muted-foreground/50 hover:text-muted-foreground focus-visible:ring-ring inline-flex rounded-full outline-none focus-visible:ring-2"
            >
              <Info className="size-3" aria-hidden />
            </TooltipTrigger>
            <TooltipContent>{hint}</TooltipContent>
          </Tooltip>
        ) : null}
      </div>
      {children}
    </section>
  );
}

/**
 * The full-detail drawer. Spells out the provenance of each block — the theme +
 * suggested fix are AI-generated, the example questions are real user input —
 * and lets the operator triage (mark addressed / dismissed / reopen) in place.
 */
function GapDetailSheet({
  row,
  canUpdate,
  isPending,
  onSetStatus,
}: {
  row: GapClusterRowView;
  canUpdate: boolean;
  isPending: boolean;
  onSetStatus: (id: string, status: GapStatus) => void;
}) {
  const t = useTranslations("Insights.index");
  const format = useFormatter();
  const [open, setOpen] = useState(false);

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger
        aria-label={t("detail.viewDetail")}
        className="text-foreground hover:text-brand focus-visible:ring-brand-ring group flex w-full min-w-0 items-start gap-1 rounded text-left font-medium transition-colors outline-none focus-visible:ring-2"
      >
        <ChevronRight
          className="text-muted-foreground group-hover:text-brand mt-1 size-3.5 shrink-0"
          aria-hidden
        />
        <span className="min-w-0">{row.themeLabel}</span>
      </SheetTrigger>

      <SheetContent className="w-full gap-0 overflow-y-auto sm:max-w-md">
        <SheetHeader className="min-w-0">
          <SheetTitle className="text-[15px] leading-snug font-normal break-words">
            {row.themeLabel}
          </SheetTitle>
          <SheetDescription className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <StatusBadge status={row.status} />
            <span className="text-muted-foreground text-[12px]">{row.collectionName ?? "—"}</span>
            <span aria-hidden className="text-muted-foreground">
              ·
            </span>
            <span className="text-muted-foreground text-[12px]">
              {t("detail.questionCount", { count: row.queryCount })}
            </span>
          </SheetDescription>
        </SheetHeader>

        <div className="grid min-w-0 gap-5 px-4 pb-6">
          <p className="text-muted-foreground text-[12px] leading-relaxed">{t("detail.intro")}</p>

          <DetailSection title={t("detail.suggestedAction")} hint={t("detail.suggestedActionHint")}>
            <p className="text-foreground text-[13px] leading-relaxed italic">
              {row.suggestedAction}
            </p>
          </DetailSection>

          <DetailSection title={t("detail.signals")} hint={t("detail.signalsHint")}>
            <SignalBadges kinds={row.signalKinds} />
          </DetailSection>

          <DetailSection title={t("detail.exampleQueries")} hint={t("detail.exampleQueriesHint")}>
            {row.exampleQueries.length > 0 ? (
              <ul className="grid gap-1.5">
                {row.exampleQueries.map((q, i) => (
                  <li
                    key={`${i}-${q}`}
                    className="text-foreground bg-muted/40 rounded-md px-2.5 py-1.5 text-[12px]"
                  >
                    {q}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-muted-foreground text-[12px]">{t("detail.noQueries")}</p>
            )}
          </DetailSection>

          <DetailSection title={t("detail.lastSeen")} hint={t("detail.lastSeenHint")}>
            <p className="text-muted-foreground text-[12px]">
              {format.dateTime(new Date(row.lastSeen), { dateStyle: "medium", timeStyle: "short" })}
            </p>
          </DetailSection>
        </div>

        {canUpdate ? (
          <SheetFooter className="bg-popover sticky bottom-0 flex-row flex-wrap items-center gap-2 border-t">
            <span className="text-muted-foreground mr-auto text-[11px] tracking-wide uppercase">
              {t("detail.triage")}
            </span>
            {ALL_STATUSES.filter((s) => s !== row.status).map((s) => (
              <Button
                key={s}
                variant={s === "addressed" ? "default" : "outline"}
                size="sm"
                disabled={isPending}
                onClick={() => {
                  onSetStatus(row.id, s);
                  setOpen(false);
                }}
              >
                {t(`actions.setTo.${s}`)}
              </Button>
            ))}
          </SheetFooter>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

export function GapClustersTable({ rows }: { rows: GapClusterRowView[] }) {
  const t = useTranslations("Insights.index");
  const tCommon = useTranslations("Common");
  const format = useFormatter();
  const router = useRouter();
  const ability = useAbility<AppAbility>();
  const canUpdate = ability.can("update", "Insights");
  const [isPending, startTransition] = useTransition();

  function setStatus(id: string, status: GapStatus) {
    startTransition(async () => {
      await updateGapStatusAction(id, { status });
      router.refresh();
    });
  }

  const columns: ColumnDef<GapClusterRowView>[] = [
    {
      id: "theme",
      header: t("columns.theme"),
      cell: ({ row }) => (
        <div className="min-w-0">
          <GapDetailSheet
            row={row.original}
            canUpdate={canUpdate}
            isPending={isPending}
            onSetStatus={setStatus}
          />
          <p className="text-muted-foreground mt-0.5 ml-[1.125rem] line-clamp-2 text-[12px]">
            {row.original.suggestedAction}
          </p>
          <div className="mt-1.5 ml-[1.125rem]">
            <SignalBadges kinds={row.original.signalKinds} />
          </div>
        </div>
      ),
    },
    {
      id: "collection",
      header: t("columns.collection"),
      cell: ({ row }) => (
        <span className="text-muted-foreground text-[12px]">
          {row.original.collectionName ?? "—"}
        </span>
      ),
      meta: { width: "w-44", truncate: true },
    },
    {
      id: "count",
      header: t("columns.count"),
      cell: ({ row }) => (
        <span className="text-muted-foreground font-mono text-[12px]">
          {format.number(row.original.queryCount)}
        </span>
      ),
      meta: { width: "w-20", align: "right" },
    },
    {
      id: "status",
      header: t("columns.status"),
      cell: ({ row }) => <StatusBadge status={row.original.status} />,
      meta: { width: "w-28" },
    },
    ...(canUpdate
      ? [
          {
            id: "actions",
            header: () => <span className="sr-only">{tCommon("actions")}</span>,
            cell: ({ row }) => (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-7"
                      aria-label={t("actions.label")}
                      disabled={isPending}
                    />
                  }
                >
                  <MoreHorizontal className="size-4" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {ALL_STATUSES.filter((s) => s !== row.original.status).map((s) => (
                    <DropdownMenuItem key={s} onClick={() => setStatus(row.original.id, s)}>
                      {t(`actions.setTo.${s}`)}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            ),
            meta: { width: "w-12", align: "right" },
          } satisfies ColumnDef<GapClusterRowView>,
        ]
      : []),
  ];

  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(r) => r.id}
      rowClassName={() => "align-top"}
      aria-label={t("title")}
    />
  );
}
