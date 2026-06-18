"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ChevronDown, ChevronRight, FileSearch, RotateCcw, ShieldCheck } from "lucide-react";

import { Link, useRouter } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import type { PiiKind } from "@/lib/pii/kinds";
import {
  addPiiSafeValueAction,
  addPiiSafeValuesAction,
  removePiiSafeValueAction,
} from "@/app/actions/compliance";

export type FlaggedRowView = {
  kind: PiiKind;
  value: string;
  documentCount: number;
  /** Same page with `vkind`/`value` toggled — expands/collapses the occurrences. */
  toggleHref: string;
  expanded: boolean;
};

export type TrustedRowView = {
  /** `pii_safe_value.id` — the handle the Återställ action removes. */
  id: string;
  kind: PiiKind;
  value: string;
};

const rowKey = (r: { kind: PiiKind; value: string }) => `${r.kind}:${r.value}`;

export function PersonalDataRegister({
  status,
  flaggedRows,
  trustedRows,
  flaggedCount,
  trustedCount,
  canManage,
  flaggedHref,
  trustedHref,
  expandedContent,
}: {
  status: "flagged" | "trusted";
  flaggedRows: FlaggedRowView[];
  trustedRows: TrustedRowView[];
  flaggedCount: number;
  trustedCount: number;
  canManage: boolean;
  flaggedHref: string;
  trustedHref: string;
  /** Server-rendered occurrence panel for the expanded flagged row, if any. */
  expandedContent?: React.ReactNode;
}) {
  const t = useTranslations("Compliance");
  const router = useRouter();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  // Selection is scoped to the current tab + filter view; drop it whenever the
  // visible flagged set changes (tab switch, filter, paginate). Resetting during
  // render — the React-recommended "adjust state on prop change" pattern — so no
  // effect/cascading render is needed.
  const signature = `${status}:${flaggedRows.map((r) => rowKey(r)).join(",")}`;
  const [prevSignature, setPrevSignature] = useState(signature);
  if (signature !== prevSignature) {
    setPrevSignature(signature);
    setSelected(new Set());
  }

  function toggleSelected(key: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  const allSelected = flaggedRows.length > 0 && selected.size === flaggedRows.length;
  const someSelected = selected.size > 0;

  function toggleAll() {
    setSelected(allSelected ? new Set() : new Set(flaggedRows.map((r) => rowKey(r))));
  }

  function markOneSafe(row: FlaggedRowView) {
    setBusyKey(rowKey(row));
    startTransition(async () => {
      try {
        const res = await addPiiSafeValueAction({ kind: row.kind, value: row.value });
        toast.success(t("trust.toastAdded", { count: res.affectedDocuments }));
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("trust.toastFailed"));
      } finally {
        setBusyKey(null);
      }
    });
  }

  function markSelectedSafe() {
    const values = flaggedRows
      .filter((r) => selected.has(rowKey(r)))
      .map((r) => ({ kind: r.kind, value: r.value }));
    if (values.length === 0) return;
    startTransition(async () => {
      try {
        const res = await addPiiSafeValuesAction({ values });
        toast.success(t("bulk.toastAdded", { count: res.added }));
        setSelected(new Set());
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("trust.toastFailed"));
      }
    });
  }

  function restore(row: TrustedRowView) {
    setBusyKey(rowKey(row));
    startTransition(async () => {
      try {
        const res = await removePiiSafeValueAction(row.id);
        toast.success(t("restore.toastRemoved", { count: res.affectedDocuments }));
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("restore.toastFailed"));
      } finally {
        setBusyKey(null);
      }
    });
  }

  return (
    <div className="grid gap-3">
      <SegmentedTabs
        status={status}
        flaggedHref={flaggedHref}
        trustedHref={trustedHref}
        flaggedCount={flaggedCount}
        trustedCount={trustedCount}
      />

      <div className="border-border bg-card overflow-hidden rounded-xl border">
        {status === "flagged" ? (
          <>
            {canManage ? (
              <div className="border-border-subtle flex items-center gap-3 border-b px-4 py-2.5">
                <Checkbox
                  checked={allSelected}
                  indeterminate={someSelected && !allSelected}
                  onCheckedChange={toggleAll}
                  disabled={flaggedRows.length === 0 || pending}
                  aria-label={t("bulk.selectAll")}
                />
                {someSelected ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="text-success"
                    onClick={markSelectedSafe}
                    disabled={pending}
                  >
                    <ShieldCheck className="size-3.5" aria-hidden />
                    {t("bulk.markSafe", { count: selected.size })}
                  </Button>
                ) : (
                  <>
                    <span className="text-foreground text-[13px]">{t("bulk.selectAll")}</span>
                    <span className="text-muted-foreground ml-auto text-[12px]">
                      {t("bulk.hint")}
                    </span>
                  </>
                )}
              </div>
            ) : null}

            {flaggedRows.length === 0 ? (
              <p className="text-muted-foreground px-4 py-10 text-center text-[13px]">
                {t("emptyFlagged")}
              </p>
            ) : null}

            {flaggedRows.map((row) => {
              const key = rowKey(row);
              return (
                <div key={key} className="border-border-subtle border-b last:border-b-0">
                  <div
                    className={cn(
                      "flex items-center gap-3 px-4 py-3 transition-colors",
                      row.expanded ? "bg-surface-2" : "hover:bg-surface-1",
                    )}
                  >
                    {canManage ? (
                      <Checkbox
                        checked={selected.has(key)}
                        onCheckedChange={() => toggleSelected(key)}
                        disabled={pending}
                        aria-label={row.value}
                      />
                    ) : null}
                    <Badge variant="outline" className="shrink-0 text-[10px]">
                      {t(`kinds.${row.kind}`)}
                    </Badge>
                    <Link
                      href={row.toggleHref}
                      scroll={false}
                      className={cn(
                        "hover:text-brand flex min-w-0 flex-1 items-center gap-1.5 font-mono text-[13px] transition-colors",
                        row.expanded ? "text-brand font-medium" : "text-brand-strong",
                      )}
                      title={row.value}
                    >
                      {row.expanded ? (
                        <ChevronDown className="size-3.5 shrink-0" aria-hidden />
                      ) : (
                        <ChevronRight className="size-3.5 shrink-0" aria-hidden />
                      )}
                      <span className="truncate">{row.value}</span>
                    </Link>
                    <Link
                      href={row.toggleHref}
                      scroll={false}
                      className="text-muted-foreground hover:text-brand inline-flex shrink-0 items-center gap-1 font-mono text-[12px] tabular-nums transition-colors"
                      aria-label={t("occurrences.heading", { count: row.documentCount })}
                    >
                      <FileSearch className="size-3.5" aria-hidden />
                      {row.documentCount}
                    </Link>
                    <Badge variant="warning" className="shrink-0 text-[10px]">
                      {t("table.flaggedBadge")}
                    </Badge>
                    {canManage ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="text-success shrink-0"
                        onClick={() => markOneSafe(row)}
                        disabled={pending && busyKey === key}
                      >
                        <ShieldCheck className="size-3.5" aria-hidden />
                        {t("table.markSafe")}
                      </Button>
                    ) : null}
                  </div>
                  {row.expanded ? expandedContent : null}
                </div>
              );
            })}
          </>
        ) : trustedRows.length === 0 ? (
          <p className="text-muted-foreground px-4 py-10 text-center text-[13px]">
            {t("emptyTrusted")}
          </p>
        ) : (
          trustedRows.map((row) => {
            const key = rowKey(row);
            return (
              <div
                key={row.id}
                className="border-border-subtle hover:bg-surface-1 flex items-center gap-3 border-b px-4 py-3 transition-colors last:border-b-0"
              >
                <Badge variant="outline" className="shrink-0 text-[10px]">
                  {t(`kinds.${row.kind}`)}
                </Badge>
                <span
                  className="text-success min-w-0 flex-1 truncate font-mono text-[13px]"
                  title={row.value}
                >
                  {row.value}
                </span>
                <Badge variant="success" className="shrink-0 text-[10px]">
                  {t("table.safeBadge")}
                </Badge>
                {canManage ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="shrink-0"
                    onClick={() => restore(row)}
                    disabled={pending && busyKey === key}
                  >
                    <RotateCcw className="size-3.5" aria-hidden />
                    {t("restore.button")}
                  </Button>
                ) : null}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

function SegmentedTabs({
  status,
  flaggedHref,
  trustedHref,
  flaggedCount,
  trustedCount,
}: {
  status: "flagged" | "trusted";
  flaggedHref: string;
  trustedHref: string;
  flaggedCount: number;
  trustedCount: number;
}) {
  const t = useTranslations("Compliance");
  return (
    <div className="bg-muted inline-flex w-fit items-center gap-1 rounded-lg p-[3px]">
      <TabPill href={flaggedHref} active={status === "flagged"} count={flaggedCount}>
        {t("tabs.flagged")}
      </TabPill>
      <TabPill href={trustedHref} active={status === "trusted"} count={trustedCount}>
        {t("tabs.trusted")}
      </TabPill>
    </div>
  );
}

function TabPill({
  href,
  active,
  count,
  children,
}: {
  href: string;
  active: boolean;
  count: number;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      scroll={false}
      aria-current={active ? "page" : undefined}
      className={cn(
        "inline-flex items-center gap-2 rounded-md px-3 py-1 text-[13px] font-semibold transition-colors",
        active
          ? "bg-background text-foreground shadow-sm"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
      <span className="bg-surface-2 text-muted-foreground inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 font-mono text-[10px]">
        {count}
      </span>
    </Link>
  );
}
