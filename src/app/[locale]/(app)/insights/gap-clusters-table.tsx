"use client";

import { useState, useTransition } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { useAbility } from "@casl/react";
import { Check, ChevronRight, Info, Lightbulb, MoreHorizontal, Sparkles } from "lucide-react";
import { toast } from "sonner";
import type { ColumnDef } from "@tanstack/react-table";

import { cn } from "@/lib/utils";
import { Link, useRouter } from "@/i18n/navigation";
import type { AppAbility } from "@/lib/auth/rbac";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DataTable } from "@/components/ui/data-table";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import {
  suggestGapRemediationAction,
  applyGapRemediationAction,
} from "@/app/actions/gap-remediation";
import type {
  HydratedRemediationAction,
  SuggestGapRemediationResult,
} from "@/lib/commands/gap-remediation";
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
import type { AppliedRemediation, GapStatus } from "@/lib/analytics/gap-clusters";

export type GapClusterRowView = {
  id: string;
  status: GapStatus;
  themeLabel: string;
  suggestedAction: string;
  collectionName: string | null;
  collectionSlug: string | null;
  queryCount: number;
  signalKinds: string[];
  exampleQueries: string[];
  appliedRemediations: AppliedRemediation[];
  lastSeen: string;
};

type BadgeVariant = React.ComponentProps<typeof Badge>["variant"];

// Open gaps want attention (amber); addressed are resolved (green + check);
// dismissed are intentionally parked (neutral).
const STATUS_TONE: Record<GapStatus, StatusTone> = {
  open: "warning",
  addressed: "positive",
  dismissed: "neutral",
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

function GapStatusBadge({ status }: { status: GapStatus }) {
  const t = useTranslations("Insights.index");
  return (
    <StatusBadge
      tone={STATUS_TONE[status]}
      indicator={status === "addressed" ? "check" : status === "open" ? "dot" : "none"}
    >
      {t(`status.${status}`)}
    </StatusBadge>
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

const CONFIDENCE_BADGE: Record<HydratedRemediationAction["confidence"], BadgeVariant> = {
  high: "success",
  medium: "warning",
  low: "secondary",
};

/**
 * The space a remediation action targets: an install can redirect to another
 * space (`targetSlug`); every other kind acts on the gap's own space; a
 * create_space action's space does not exist yet, so it is not linkable.
 */
function actionTargetSlug(
  action: HydratedRemediationAction["action"],
  gapSlug: string | null,
): string | null {
  if (action.kind === "create_space") return null;
  if (action.kind === "install_catalog_source") return action.targetSlug ?? gapSlug;
  return gapSlug;
}

/**
 * Read-only resolution trail: what fixes were applied to this gap and when.
 * Shown to every role so a returning operator sees the gap was acted on,
 * rather than a blank "suggest" button.
 */
function AppliedFixes({
  applied,
  gapSlug,
}: {
  applied: AppliedRemediation[];
  gapSlug: string | null;
}) {
  const t = useTranslations("Insights.index");
  const format = useFormatter();
  return (
    <ul className="grid gap-2">
      {applied.map((a, i) => (
        <li
          key={i}
          className="border-success/30 bg-success/5 grid gap-1 rounded-md border px-2.5 py-2"
        >
          <span className="text-foreground text-[12px] font-medium">
            {t(`remediation.kind.${a.kind}`)}: {a.label}
          </span>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <SpacePill name={a.targetSpace} slug={a.kind === "create_space" ? null : gapSlug} />
            <span className="text-muted-foreground text-[11px]">
              {format.dateTime(new Date(a.appliedAt), { dateStyle: "medium", timeStyle: "short" })}
            </span>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** The established space pill, optionally linking to the collection. */
function SpacePill({ name, slug }: { name: string; slug: string | null }) {
  const pill = (
    <Badge variant="secondary" className="text-[10px]">
      {name}
    </Badge>
  );
  if (!slug) return pill;
  return (
    <Link
      href={`/collections/${slug}`}
      className="focus-visible:ring-ring rounded-full transition-opacity outline-none hover:opacity-80 focus-visible:ring-2"
    >
      {pill}
    </Link>
  );
}

/**
 * The remediation assistant: asks the helper model to turn this gap into
 * concrete, hydrated actions (install a source, tune a crawl, enable rerank,
 * create a space), lets the operator pick which to apply, and applies them
 * through the shared command, marking the gap addressed. Mirrors the
 * suggest/review/apply shape of the space-setup wizard.
 */
function RemediationPanel({
  clusterId,
  gapSlug,
  hasApplied,
  onApplied,
}: {
  clusterId: string;
  gapSlug: string | null;
  hasApplied: boolean;
  onApplied: () => void;
}) {
  const t = useTranslations("Insights.index");
  const [result, setResult] = useState<SuggestGapRemediationResult | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [isSuggesting, startSuggest] = useTransition();
  const [isApplying, startApply] = useTransition();

  function suggest() {
    startSuggest(async () => {
      try {
        const res = (await suggestGapRemediationAction({
          clusterId,
        })) as SuggestGapRemediationResult;
        setResult(res);
        // Pre-select every suggested action; the operator unticks what they skip.
        setSelected(res.ok ? new Set(res.actions.map((_, i) => i)) : new Set());
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    });
  }

  function toggle(i: number) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });
  }

  function apply() {
    if (!result?.ok) return;
    const actions = result.actions.filter((_, i) => selected.has(i)).map((a) => a.action);
    if (actions.length === 0) return;
    startApply(async () => {
      try {
        await applyGapRemediationAction({ clusterId, actions, markAddressed: true });
        toast.success(t("remediation.applied", { count: actions.length }));
        onApplied();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    });
  }

  if (!result) {
    return (
      <Button variant="outline" size="sm" onClick={suggest} disabled={isSuggesting}>
        <Sparkles className="size-3.5" aria-hidden />
        {isSuggesting
          ? t("remediation.suggesting")
          : hasApplied
            ? t("remediation.suggestMore")
            : t("remediation.suggest")}
      </Button>
    );
  }

  if (!result.ok) {
    return (
      <p className="text-muted-foreground text-[12px]">
        {t(`remediation.reason.${result.reason}`)}
      </p>
    );
  }

  if (result.actions.length === 0) {
    return <p className="text-muted-foreground text-[12px]">{t("remediation.none")}</p>;
  }

  const selectedCount = selected.size;

  return (
    <div className="grid gap-3">
      <ul className="grid gap-2">
        {result.actions.map((a, i) => (
          <li key={i} className="bg-muted/40 flex items-start gap-2 rounded-md px-2.5 py-2">
            <Checkbox
              checked={selected.has(i)}
              onCheckedChange={() => toggle(i)}
              className="mt-0.5"
              aria-label={a.label}
            />
            <div className="grid min-w-0 gap-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-foreground text-[12px] font-medium">
                  {t(`remediation.kind.${a.action.kind}`)}: {a.label}
                </span>
                <Badge variant={CONFIDENCE_BADGE[a.confidence]} className="text-[10px]">
                  {t(`remediation.confidence.${a.confidence}`)}
                </Badge>
              </div>
              <SpacePill name={a.targetSpace} slug={actionTargetSlug(a.action, gapSlug)} />
              <span className="text-muted-foreground text-[12px] leading-snug">{a.reason}</span>
            </div>
          </li>
        ))}
      </ul>
      <div className="flex items-center gap-2">
        <Button size="sm" onClick={apply} disabled={isApplying || selectedCount === 0}>
          {isApplying
            ? t("remediation.applying")
            : t("remediation.apply", { count: selectedCount })}
        </Button>
        <Button variant="ghost" size="sm" onClick={suggest} disabled={isSuggesting || isApplying}>
          {t("remediation.regenerate")}
        </Button>
      </div>
    </div>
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
  onRefresh,
}: {
  row: GapClusterRowView;
  canUpdate: boolean;
  isPending: boolean;
  onSetStatus: (id: string, status: GapStatus) => void;
  onRefresh: () => void;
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
            <GapStatusBadge status={row.status} />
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

          {row.appliedRemediations.length > 0 ? (
            <DetailSection
              title={t("remediation.appliedTitle")}
              hint={t("remediation.appliedHint")}
            >
              <AppliedFixes applied={row.appliedRemediations} gapSlug={row.collectionSlug} />
            </DetailSection>
          ) : null}

          {canUpdate ? (
            <DetailSection title={t("remediation.title")} hint={t("remediation.hint")}>
              <RemediationPanel
                clusterId={row.id}
                gapSlug={row.collectionSlug}
                hasApplied={row.appliedRemediations.length > 0}
                onApplied={() => {
                  onRefresh();
                  setOpen(false);
                }}
              />
            </DetailSection>
          ) : null}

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
  const router = useRouter();
  const ability = useAbility<AppAbility>();
  const canUpdate = ability.can("update", "Insights");
  const [isPending, startTransition] = useTransition();

  // Scale the inline volume bars to the busiest gap on the page.
  const maxCount = Math.max(1, ...rows.map((r) => r.queryCount));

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
            onRefresh={() => router.refresh()}
          />
          <div className="mt-0.5 ml-[1.125rem] flex items-start gap-1.5">
            <Lightbulb className="text-brand mt-[3px] size-3 shrink-0" aria-hidden />
            <p className="text-muted-foreground line-clamp-2 text-[12px]">
              {row.original.suggestedAction}
            </p>
          </div>
          <div className="mt-1.5 ml-[1.125rem] flex flex-wrap items-center gap-1">
            {/* Severity is only meaningful while the gap is open; a resolved or
                dismissed row drops the stale tags. */}
            {row.original.status === "open" ? (
              <SignalBadges kinds={row.original.signalKinds} />
            ) : null}
            {row.original.appliedRemediations.length > 0 ? (
              <Badge variant="success" className="gap-1 text-[10px]">
                <Check className="size-3" aria-hidden />
                {t("remediation.appliedCount", { count: row.original.appliedRemediations.length })}
              </Badge>
            ) : null}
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
      cell: ({ row }) => <VolumeCell count={row.original.queryCount} max={maxCount} />,
      meta: { width: "w-24", align: "right" },
    },
    {
      id: "status",
      header: t("columns.status"),
      cell: ({ row }) => <GapStatusBadge status={row.original.status} />,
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
      // Resolved / dismissed gaps fade back so the open queue reads first;
      // hover restores them for a closer look.
      rowClassName={(r) =>
        cn("align-top", r.status !== "open" && "opacity-55 transition-opacity hover:opacity-100")
      }
      aria-label={t("title")}
    />
  );
}

/** Query volume as a number + a bar scaled to the busiest gap on the page. */
function VolumeCell({ count, max }: { count: number; max: number }) {
  const format = useFormatter();
  const pct = Math.round((count / max) * 100);
  return (
    <span className="flex items-center justify-end gap-2">
      <span className="text-foreground font-heading text-[14px] font-semibold tabular-nums">
        {format.number(count)}
      </span>
      <span className="bg-border h-1 w-9 shrink-0 overflow-hidden rounded-full">
        <span className="bg-brand/50 block h-full rounded-full" style={{ width: `${pct}%` }} />
      </span>
    </span>
  );
}
