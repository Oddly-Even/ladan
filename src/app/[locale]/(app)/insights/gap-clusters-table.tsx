"use client";

import { useCallback, useEffect, useMemo, useState, useTransition } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { useAbility } from "@casl/react";
import { Check, ChevronRight, Lightbulb, MoreHorizontal, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import type { ColumnDef } from "@tanstack/react-table";

import { cn } from "@/lib/utils";
import { Link, useRouter } from "@/i18n/navigation";
import type { AppAbility } from "@/lib/auth/rbac";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTable } from "@/components/ui/data-table";
import { InlineConfirm } from "@/components/ui/inline-confirm";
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
} from "@/components/ui/sheet";
import { updateGapStatusAction } from "@/app/actions/insights";
import type { AppliedRemediation, GapStatus } from "@/lib/analytics/gap-clusters";
import type { ServiceRef } from "@/lib/services/relations";
import { ServiceChips } from "@/app/[locale]/(app)/_components/service-refs";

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
  /** Every service consuming the gap's collection (gaps stay collection-owned). */
  services: ServiceRef[];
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

// "Recommended" picks the highest-confidence action; the rest become the
// `eller` alternatives.
const CONFIDENCE_RANK: Record<HydratedRemediationAction["confidence"], number> = {
  high: 0,
  medium: 1,
  low: 2,
};

// "Generera om" is a billed helper-model call — gate it behind a cooldown so a
// double-click can't fan out spend.
const REGEN_COOLDOWN_MS = 60_000;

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

/** A labelled section inside the detail drawer. Each is led by a mono eyelabel. */
function DetailSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="grid gap-2">
      <h3 className="text-muted-foreground text-[11px] tracking-wide uppercase">{title}</h3>
      {children}
    </section>
  );
}

/**
 * Read-only resolution trail: what fixes were applied to this gap and when.
 * Shown to every role so a returning operator sees the gap was acted on.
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
 * The merged "Åtgärd" block: the mined prose suggestion plus a remediation
 * action set — ONE recommended primary (the highest-confidence fix, usually
 * into the gap's existing space) and the rest as `eller` alternatives. Each
 * button applies its single action through the shared command and marks the gap
 * addressed. "Generera om" re-asks the helper model (rate-limited); the previous
 * suggestion stays visible until a new one succeeds.
 */
function RemediationActions({
  clusterId,
  prose,
  hasApplied,
  onApplied,
}: {
  clusterId: string;
  prose: string;
  hasApplied: boolean;
  onApplied: () => void;
}) {
  const t = useTranslations("Insights.index");
  const tCommon = useTranslations("Common");

  // Kind-phrased button label; the install variant folds in the target space.
  const actionLabel = useCallback(
    (a: HydratedRemediationAction): string =>
      a.action.kind === "install_catalog_source"
        ? t("remediation.actionLabel.install_catalog_source", { target: a.targetSpace })
        : t(`remediation.actionLabel.${a.action.kind}`),
    [t],
  );

  const [result, setResult] = useState<SuggestGapRemediationResult | null>(null);
  const [isSuggesting, startSuggest] = useTransition();
  const [isApplying, startApply] = useTransition();
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  // Tick once a second only while cooling down, so the rate hint clears itself.
  useEffect(() => {
    if (now >= cooldownUntil) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [now, cooldownUntil]);

  const cooling = now < cooldownUntil;

  const suggest = useCallback(() => {
    if (Date.now() < cooldownUntil) return;
    startSuggest(async () => {
      try {
        const res = (await suggestGapRemediationAction({
          clusterId,
        })) as SuggestGapRemediationResult;
        // Keep the previous suggestion on a soft failure; only swap on success.
        setResult(res);
        setCooldownUntil(Date.now() + REGEN_COOLDOWN_MS);
        setNow(Date.now());
      } catch (err) {
        // Localized headline; the server detail (untranslated) rides along as
        // the description instead of being the message.
        toast.error(t("remediation.suggestFailed"), {
          description: err instanceof Error ? err.message : String(err),
        });
      }
    });
  }, [clusterId, cooldownUntil, t]);

  const applyOne = useCallback(
    (action: HydratedRemediationAction["action"]) => {
      startApply(async () => {
        try {
          await applyGapRemediationAction({ clusterId, actions: [action], markAddressed: true });
          toast.success(t("remediation.applied", { count: 1 }));
          onApplied();
        } catch (err) {
          toast.error(t("remediation.applyFailed"), {
            description: err instanceof Error ? err.message : String(err),
          });
        }
      });
    },
    [clusterId, onApplied, t],
  );

  // Rank actions so the most-confident becomes the recommended primary; the
  // rest fall to the `eller` alternatives.
  const [recommended, ...alternatives] = useMemo(() => {
    if (!result?.ok) return [];
    return [...result.actions].sort(
      (a, b) => CONFIDENCE_RANK[a.confidence] - CONFIDENCE_RANK[b.confidence],
    );
  }, [result]);

  const busy = isSuggesting || isApplying;

  return (
    <div className="border-brand-ring bg-brand-muted/40 grid gap-3 rounded-xl border p-3">
      <p className="text-foreground text-[13px] leading-relaxed">{prose}</p>
      <p className="text-muted-foreground text-[12px]">{t("detail.suggestedActionHint")}</p>

      {recommended ? (
        <div className="grid gap-2.5">
          <div className="grid gap-1.5">
            <span className="text-brand-strong text-[10px] font-medium tracking-wide uppercase">
              {t("remediation.recommended")}
            </span>
            {/* Applying mutates the knowledge base (installs sources, creates
                spaces, retunes crawls) AND marks the gap addressed — so the
                click gets an in-place receipt-before-the-fact, never a second
                modal (InlineConfirm doctrine inside open dialogs). */}
            <div>
              <InlineConfirm
                variant="default"
                size="sm"
                disabled={busy}
                title={recommended.reason}
                label={
                  <>
                    <Lightbulb className="size-3.5" aria-hidden />
                    <span className="truncate">{actionLabel(recommended)}</span>
                  </>
                }
                prompt={t("remediation.confirmPrompt", {
                  label: recommended.label,
                  target: recommended.targetSpace,
                })}
                confirmLabel={t("remediation.confirmApply")}
                cancelLabel={tCommon("cancel")}
                onConfirm={() => applyOne(recommended.action)}
              />
            </div>
          </div>

          {alternatives.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-muted-foreground text-[12px]">{t("remediation.or")}</span>
              {alternatives.map((a, i) => (
                <InlineConfirm
                  key={i}
                  variant="outline"
                  size="sm"
                  buttonClassName="rounded-full"
                  disabled={busy}
                  title={a.reason}
                  label={<span className="truncate">{actionLabel(a)}</span>}
                  prompt={t("remediation.confirmPrompt", {
                    label: a.label,
                    target: a.targetSpace,
                  })}
                  confirmLabel={t("remediation.confirmApply")}
                  cancelLabel={tCommon("cancel")}
                  onConfirm={() => applyOne(a.action)}
                />
              ))}
            </div>
          ) : null}
        </div>
      ) : result?.ok ? (
        <p className="text-muted-foreground text-[12px]">{t("remediation.none")}</p>
      ) : result && !result.ok ? (
        <p className="text-muted-foreground text-[12px]">
          {t(`remediation.reason.${result.reason}`)}
        </p>
      ) : null}

      <div className="border-brand-ring/60 flex items-center gap-2 border-t pt-2.5">
        <Button
          variant="ghost"
          size="sm"
          className="text-muted-foreground h-auto px-1.5 py-1"
          disabled={busy || cooling}
          onClick={suggest}
        >
          <RefreshCw className={cn("size-3.5", isSuggesting && "animate-spin")} aria-hidden />
          {isSuggesting
            ? t("remediation.suggesting")
            : result
              ? t("remediation.regenerate")
              : hasApplied
                ? t("remediation.suggestMore")
                : t("remediation.suggest")}
        </Button>
        <span className="text-muted-foreground/70 ml-auto font-mono text-[11px]">
          {t("remediation.rateHint")}
        </span>
      </div>
    </div>
  );
}

/**
 * The full-detail drawer, controlled by the table so J/K can walk the queue.
 * Spells out provenance — the theme + suggested fix are AI-generated, the
 * example questions are real user input — and lets the operator triage in place.
 */
function GapDetailSheet({
  row,
  canUpdate,
  isPending,
  onOpenChange,
  onPrev,
  onNext,
  onSetStatus,
  onRefresh,
}: {
  row: GapClusterRowView;
  canUpdate: boolean;
  isPending: boolean;
  onOpenChange: (open: boolean) => void;
  onPrev: () => void;
  onNext: () => void;
  onSetStatus: (id: string, status: GapStatus, advance: boolean) => void;
  onRefresh: () => void;
}) {
  const t = useTranslations("Insights.index");
  const format = useFormatter();

  // Keyboard triage: J/K walk the list, E/X resolve + advance. Arrows are left
  // alone so they keep scrolling the drawer body.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      const key = e.key.toLowerCase();
      if (key === "j") {
        e.preventDefault();
        onNext();
      } else if (key === "k") {
        e.preventDefault();
        onPrev();
      } else if (canUpdate && key === "e" && row.status !== "addressed") {
        e.preventDefault();
        onSetStatus(row.id, "addressed", true);
      } else if (canUpdate && key === "x" && row.status !== "dismissed") {
        e.preventDefault();
        onSetStatus(row.id, "dismissed", true);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [row.id, row.status, canUpdate, onNext, onPrev, onSetStatus]);

  return (
    <Sheet open onOpenChange={onOpenChange}>
      <SheetContent className="w-full gap-0 overflow-y-auto sm:max-w-md">
        <SheetHeader className="min-w-0">
          <SheetTitle className="text-[15px] leading-snug font-normal break-words">
            {row.themeLabel}
          </SheetTitle>
          <SheetDescription className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <GapStatusBadge status={row.status} />
            <span className="text-muted-foreground text-[12px]">{row.collectionName ?? "—"}</span>
            <ServiceChips services={row.services} anchor="quality" max={3} />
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

          <DetailSection title={t("detail.suggestedAction")}>
            {canUpdate ? (
              <RemediationActions
                clusterId={row.id}
                prose={row.suggestedAction}
                hasApplied={row.appliedRemediations.length > 0}
                onApplied={onRefresh}
              />
            ) : (
              <div className="border-brand-ring bg-brand-muted/40 rounded-xl border p-3">
                <p className="text-foreground text-[13px] leading-relaxed italic">
                  {row.suggestedAction}
                </p>
              </div>
            )}
          </DetailSection>

          {row.appliedRemediations.length > 0 ? (
            <DetailSection title={t("remediation.appliedTitle")}>
              <AppliedFixes applied={row.appliedRemediations} gapSlug={row.collectionSlug} />
            </DetailSection>
          ) : null}

          <DetailSection title={t("detail.exampleQueries")}>
            {row.exampleQueries.length > 0 ? (
              <>
                <Badge variant="outline" className="w-fit text-[10px]">
                  {t("detail.questionScale", {
                    shown: row.exampleQueries.length,
                    total: row.queryCount,
                  })}
                </Badge>
                <ul className="grid gap-1.5">
                  {row.exampleQueries.map((q, i) => (
                    <li key={`${i}-${q}`}>
                      <Link
                        href={`/insights/queries?q=${encodeURIComponent(q)}`}
                        className="border-border/70 bg-muted/40 hover:border-border hover:bg-muted focus-visible:ring-ring flex items-center gap-2 rounded-md border px-2.5 py-1.5 transition-colors outline-none focus-visible:ring-2"
                      >
                        <span className="text-foreground min-w-0 flex-1 truncate text-[12px]">
                          {q}
                        </span>
                        <ChevronRight
                          className="text-muted-foreground size-3.5 shrink-0"
                          aria-hidden
                        />
                      </Link>
                    </li>
                  ))}
                </ul>
                <Link
                  href="/insights/queries"
                  className="text-brand hover:text-brand-strong focus-visible:ring-brand-ring inline-flex w-fit items-center gap-1 rounded-sm text-[12px] font-medium outline-none focus-visible:ring-2"
                >
                  {t("detail.viewAllQueries")}
                  <ChevronRight className="size-3.5" aria-hidden />
                </Link>
              </>
            ) : (
              <p className="text-muted-foreground text-[12px]">{t("detail.noQueries")}</p>
            )}
          </DetailSection>

          <DetailSection title={t("detail.signals")}>
            <SignalBadges kinds={row.signalKinds} />
          </DetailSection>

          <DetailSection title={t("detail.history")}>
            <p className="text-muted-foreground text-[12px]">
              {t("detail.lastSeenLabel")}{" "}
              {format.dateTime(new Date(row.lastSeen), { dateStyle: "medium", timeStyle: "short" })}
            </p>
          </DetailSection>
        </div>

        {canUpdate ? (
          <SheetFooter className="bg-popover sticky bottom-0 flex-row flex-wrap items-center gap-2 border-t">
            <span className="text-muted-foreground mr-auto font-mono text-[11px]">
              {t("detail.keyboardHint")}
            </span>
            {ALL_STATUSES.filter((s) => s !== row.status).map((s) => (
              <Button
                key={s}
                variant={s === "dismissed" ? "ghost" : "outline"}
                size="sm"
                disabled={isPending}
                onClick={() => onSetStatus(row.id, s, true)}
              >
                {t(`actions.setTo.${s}`)}
                {s === "addressed" ? <ActionKbd>E</ActionKbd> : null}
                {s === "dismissed" ? <ActionKbd>X</ActionKbd> : null}
              </Button>
            ))}
          </SheetFooter>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function ActionKbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="border-border text-muted-foreground ml-1 rounded border px-1 font-mono text-[10px] leading-none">
      {children}
    </kbd>
  );
}

export function GapClustersTable({
  rows,
  initialInsightId = null,
}: {
  rows: GapClusterRowView[];
  /** `?insight=<id>` from the URL — deep-links the detail drawer open. */
  initialInsightId?: string | null;
}) {
  const t = useTranslations("Insights.index");
  const tCommon = useTranslations("Common");
  const router = useRouter();
  const ability = useAbility<AppAbility>();
  const canUpdate = ability.can("update", "Insights");
  const [isPending, startTransition] = useTransition();
  const [openId, setOpenId] = useState<string | null>(initialInsightId);
  // Screen-reader receipt for E/X triage: the visual feedback is the drawer
  // advancing + the row fading, both silent to assistive tech.
  const [announcement, setAnnouncement] = useState("");

  // The open drawer lives in `?insight=<id>` so it survives reload, is shareable,
  // and the browser back-button closes it. State is the source of truth; opening
  // pushes a history entry (Back pops it shut), while J/K and resolve-advance
  // swap the id in place (replace). A `popstate` listener mirrors browser
  // navigation — clicking Back fires it with no `insight` param, closing the drawer.
  const selectInsight = useCallback((id: string | null, mode: "push" | "replace") => {
    setOpenId(id);
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("insight", id);
    else url.searchParams.delete("insight");
    const next = url.toString();
    if (mode === "push") window.history.pushState(null, "", next);
    else window.history.replaceState(null, "", next);
  }, []);

  useEffect(() => {
    function onPop() {
      setOpenId(new URL(window.location.href).searchParams.get("insight"));
    }
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // Scale the inline volume bars to the busiest gap on the page.
  const maxCount = Math.max(1, ...rows.map((r) => r.queryCount));

  const openIndex = openId ? rows.findIndex((r) => r.id === openId) : -1;
  const openRow = openIndex >= 0 ? (rows[openIndex] ?? null) : null;

  const setStatus = useCallback(
    (id: string, status: GapStatus, advance = false) => {
      if (advance) {
        const idx = rows.findIndex((r) => r.id === id);
        const nextRow = idx >= 0 ? rows[idx + 1] : undefined;
        selectInsight(nextRow?.id ?? null, "replace");
      }
      startTransition(async () => {
        await updateGapStatusAction(id, { status });
        setAnnouncement(t(`announce.${status}`));
        router.refresh();
      });
    },
    [rows, router, selectInsight, t],
  );

  const goTo = useCallback(
    (delta: number) => {
      if (openIndex < 0) return;
      const nextRow = rows[openIndex + delta];
      if (nextRow) selectInsight(nextRow.id, "replace");
    },
    [openIndex, rows, selectInsight],
  );

  const columns: ColumnDef<GapClusterRowView>[] = [
    {
      id: "theme",
      header: t("columns.theme"),
      cell: ({ row }) => (
        <div className="min-w-0">
          <button
            type="button"
            aria-label={t("detail.viewDetail")}
            onClick={() => selectInsight(row.original.id, "push")}
            className="text-foreground hover:text-brand focus-visible:ring-brand-ring group flex w-full min-w-0 items-start gap-1 rounded text-left font-medium transition-colors outline-none focus-visible:ring-2"
          >
            <ChevronRight
              className="text-muted-foreground group-hover:text-brand mt-1 size-3.5 shrink-0"
              aria-hidden
            />
            <span className="min-w-0">{row.original.themeLabel}</span>
          </button>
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
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="text-muted-foreground truncate text-[12px]">
            {row.original.collectionName ?? "—"}
          </span>
          <ServiceChips services={row.original.services} anchor="quality" compact />
        </span>
      ),
      meta: { width: "w-52", truncate: true },
    },
    {
      id: "count",
      header: t("columns.count"),
      cell: ({ row }) => <VolumeCell count={row.original.queryCount} max={maxCount} />,
      meta: { width: "w-28", align: "right" },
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
    <>
      <div aria-live="polite" role="status" className="sr-only">
        {announcement}
      </div>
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

      {openRow ? (
        <GapDetailSheet
          row={openRow}
          canUpdate={canUpdate}
          isPending={isPending}
          onOpenChange={(open) => {
            if (!open) selectInsight(null, "replace");
          }}
          onPrev={() => goTo(-1)}
          onNext={() => goTo(1)}
          onSetStatus={setStatus}
          onRefresh={() => router.refresh()}
        />
      ) : null}
    </>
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
