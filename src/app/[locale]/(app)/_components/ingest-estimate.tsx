"use client";

import { useCallback } from "react";
import { useLocale, useTranslations } from "next-intl";

import { Link } from "@/i18n/navigation";
import { Skeleton } from "@/components/ui/skeleton";
import { formatBytes } from "@/lib/format";
import { fileFormatLabel } from "@/lib/sources/source-catalog-types";
import type {
  CostRange,
  FileIngestEstimate,
  IngestEstimate,
  TokenRange,
} from "@/lib/usage/ingest-estimate";

/**
 * Shared display pieces for the pre-ingest cost preview: the crawl dialog's
 * probe rows and the file-upload step's per-type table both render from
 * here, so the two surfaces can never phrase an estimate differently.
 *
 * The estimate is informational — a failed fetch renders nothing rather than
 * blocking or alarming; the create/upload path is unaffected.
 */

export type EstimateState<T> =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "ready"; value: T };

/** ≈4 bytes of source text per embedding token — for the "text volume" row. */
const BYTES_PER_TOKEN = 4;

/**
 * Locale-aware "4,00–11,00 kr" range formatter. Clamps at öre so a wide
 * range never renders as a false "0 kr", and collapses to one value when
 * floor/ceil rounding lands the ends together.
 */
function useCostRangeFormatter() {
  const locale = useLocale();
  return useCallback(
    (cost: CostRange): string => {
      const nf = new Intl.NumberFormat(locale, {
        style: "currency",
        currency: cost.currency,
        maximumFractionDigits: 2,
      }) as Intl.NumberFormat & { formatRange?: (a: number, b: number) => string };
      if (cost.high < 0.01) return `< ${nf.format(0.01)}`;
      const low = Math.max(cost.low, 0.01);
      if (low >= cost.high) return `≈ ${nf.format(cost.high)}`;
      return nf.formatRange
        ? nf.formatRange(low, cost.high)
        : `${nf.format(low)}–${nf.format(cost.high)}`;
    },
    [locale],
  );
}

function textVolume(tokens: TokenRange): string {
  const low = formatBytes(tokens.low * BYTES_PER_TOKEN);
  const high = formatBytes(tokens.high * BYTES_PER_TOKEN);
  return low === high ? `≈ ${high}` : `${low} – ${high}`;
}

function CapWarningLine({ estimate }: { estimate: IngestEstimate | FileIngestEstimate }) {
  const t = useTranslations("Sources.estimate");
  const formatRange = useCostRangeFormatter();
  if (!estimate.capWarning || !estimate.cost) return null;
  const remaining = formatRange({
    low: estimate.capWarning.remaining,
    high: estimate.capWarning.remaining,
    currency: estimate.capWarning.currency,
  }).replace("≈ ", "");
  return (
    <p className="text-warning-strong">
      {estimate.capWarning.remaining <= 0 ? t("capExceeded") : t("capWarning", { remaining })}
    </p>
  );
}

function ProvenanceLine({
  basis,
  samples,
  windowDays,
  weakSignal,
  kind,
}: {
  basis: "history" | "heuristic";
  samples: number;
  windowDays: number;
  weakSignal?: boolean;
  kind: "crawl" | "file";
}) {
  const t = useTranslations("Sources.estimate");
  const parts: string[] = [];
  if (basis === "history") {
    parts.push(
      kind === "crawl"
        ? t("basisCrawlHistory", { pages: samples, days: windowDays })
        : t("basisFileHistory", { days: windowDays }),
    );
  } else {
    parts.push(t("basisHeuristic"));
  }
  if (weakSignal) parts.push(t("weakSignal"));
  return <p className="text-muted-foreground">{parts.join(" · ")}</p>;
}

function UnpricedHint() {
  const t = useTranslations("Sources.estimate");
  return (
    <span>
      {t("unpriced")}{" "}
      <Link href="/providers" className="text-brand hover:underline">
        {t("unpricedLink")}
      </Link>
    </span>
  );
}

/**
 * Estimate rows for the crawl dialog's probe alert — same visual grammar as
 * the surrounding PreviewAlert rows (muted label, value, xs type).
 */
export function CrawlEstimateRows({
  state,
  weakSignal,
}: {
  state: EstimateState<IngestEstimate>;
  weakSignal: boolean;
}) {
  const t = useTranslations("Sources.estimate");
  const formatRange = useCostRangeFormatter();
  if (state.kind === "idle" || state.kind === "error") return null;
  if (state.kind === "loading") {
    return (
      <div className="border-border-subtle mt-1.5 grid gap-1.5 border-t pt-2">
        <Skeleton className="h-3 w-52" />
        <Skeleton className="h-3 w-40" />
      </div>
    );
  }
  const estimate = state.value;
  return (
    <div className="border-border-subtle mt-1.5 grid gap-1 border-t pt-2">
      <div>
        <span className="text-muted-foreground">{t("textLabel")}</span>{" "}
        <span className="tabular-nums">{textVolume(estimate.tokens)}</span>
      </div>
      <div>
        <span className="text-muted-foreground">{t("costLabel")}</span>{" "}
        {estimate.cost ? (
          <span className="font-medium tabular-nums">{formatRange(estimate.cost)}</span>
        ) : (
          <UnpricedHint />
        )}
      </div>
      <CapWarningLine estimate={estimate} />
      <ProvenanceLine
        basis={estimate.basis}
        samples={estimate.samples}
        windowDays={estimate.windowDays}
        weakSignal={weakSignal}
        kind="crawl"
      />
    </div>
  );
}

/**
 * Per-type breakdown for the file-upload step: one row per mime with count,
 * size, and estimated cost; tabular files (csv/xlsx) are called out as
 * query-data with no embedding cost instead of a misleading zero.
 */
export function FileEstimateSummary({ state }: { state: EstimateState<FileIngestEstimate> }) {
  const t = useTranslations("Sources.estimate");
  const formatRange = useCostRangeFormatter();
  if (state.kind === "idle" || state.kind === "error") return null;
  if (state.kind === "loading") {
    return (
      <div className="grid gap-1.5">
        <Skeleton className="h-3 w-full" />
        <Skeleton className="h-3 w-2/3" />
      </div>
    );
  }
  const estimate = state.value;
  const hasTabular = estimate.perType.some((row) => row.tabular);
  const showHistoryNote = estimate.perType.some((row) => row.basis === "history");
  return (
    <div className="grid gap-1.5 text-xs">
      <table className="w-full border-collapse text-[13px]">
        <thead>
          <tr className="text-muted-foreground text-left text-xs">
            <th className="py-1 pr-2 font-normal">{t("typeHeader")}</th>
            <th className="px-2 py-1 text-right font-normal">{t("filesHeader")}</th>
            <th className="px-2 py-1 text-right font-normal">{t("sizeHeader")}</th>
            <th className="py-1 pl-2 text-right font-normal">{t("costHeader")}</th>
          </tr>
        </thead>
        <tbody>
          {estimate.perType.map((row) => (
            <tr key={row.mime} className="border-border-subtle border-t">
              <td className="py-1.5 pr-2">
                {fileFormatLabel(row.mime)}
                {row.tabular ? (
                  <span className="text-muted-foreground"> · {t("tabularTag")}</span>
                ) : null}
              </td>
              <td className="px-2 py-1.5 text-right tabular-nums">{row.files}</td>
              <td className="px-2 py-1.5 text-right tabular-nums">{formatBytes(row.bytes)}</td>
              <td className="py-1.5 pl-2 text-right tabular-nums">
                {row.tabular ? (
                  <span className="text-muted-foreground">{t("tabularCost")}</span>
                ) : row.cost ? (
                  formatRange(row.cost)
                ) : (
                  <span className="text-muted-foreground">{t("noPriceShort")}</span>
                )}
              </td>
            </tr>
          ))}
          <tr className="border-border border-t">
            <td className="py-1.5 pr-2 font-medium">{t("totalLabel")}</td>
            <td className="px-2 py-1.5 text-right font-medium tabular-nums">
              {estimate.totalFiles}
            </td>
            <td className="px-2 py-1.5 text-right font-medium tabular-nums">
              {formatBytes(estimate.totalBytes)}
            </td>
            <td className="py-1.5 pl-2 text-right font-medium tabular-nums">
              {estimate.cost ? (
                formatRange(estimate.cost)
              ) : (
                <span className="text-muted-foreground">{t("noPriceShort")}</span>
              )}
            </td>
          </tr>
        </tbody>
      </table>
      {estimate.cost === null && estimate.unpricedModels > 0 ? <UnpricedHint /> : null}
      {hasTabular ? <p className="text-muted-foreground">{t("tabularNote")}</p> : null}
      <CapWarningLine estimate={estimate} />
      <ProvenanceLine
        basis={showHistoryNote ? "history" : "heuristic"}
        samples={0}
        windowDays={estimate.windowDays}
        kind="file"
      />
    </div>
  );
}
