"use client";

import { useTranslations } from "next-intl";

import { cn } from "@/lib/utils";
import type { SourceStatus } from "@/lib/sources/source-catalog";

/**
 * Single source of truth for cross-kind status colour. `dot` paints the small
 * leading circle (status strip + pill); `pill` is the full chip surface. Tones
 * map to the design tokens — Falu-oxide brand for in-flight ("körs"), green
 * success for indexed, destructive for overdue/failed, neutral for queued/draft.
 */
const STATUS_TONE: Record<SourceStatus, { dot: string; pill: string }> = {
  indexed: { dot: "bg-success", pill: "bg-success-muted text-success" },
  running: { dot: "bg-brand", pill: "bg-brand-muted text-brand-strong" },
  overdue: { dot: "bg-destructive", pill: "bg-destructive-muted text-destructive" },
  queued: { dot: "bg-muted-foreground", pill: "border border-border text-muted-foreground" },
  draft: { dot: "bg-faint", pill: "border border-border text-muted-foreground" },
  failed: { dot: "bg-destructive", pill: "bg-destructive-muted text-destructive" },
};

export function statusDotClass(status: SourceStatus): string {
  return STATUS_TONE[status].dot;
}

export function SourceStatusPill({ status }: { status: SourceStatus }) {
  const t = useTranslations("Collections.sourceCatalog.status");
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium",
        STATUS_TONE[status].pill,
      )}
    >
      <span className={cn("size-1.5 shrink-0 rounded-full", STATUS_TONE[status].dot)} aria-hidden />
      {t(status)}
    </span>
  );
}

/** "● 3 indexerade · ● 1 körs · …" — aggregate counts across the whole set. */
export function StatusStrip({ summary }: { summary: { status: SourceStatus; count: number }[] }) {
  const t = useTranslations("Collections.sourceCatalog.status");
  if (summary.length === 0) return null;
  return (
    <div className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1.5 font-mono text-[12px]">
      {summary.map(({ status, count }) => (
        <span key={status} className="inline-flex items-center gap-1.5">
          <span
            className={cn("size-1.5 shrink-0 rounded-full", statusDotClass(status))}
            aria-hidden
          />
          {count} {t(`plural.${status}`)}
        </span>
      ))}
    </div>
  );
}
