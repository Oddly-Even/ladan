"use client";

import { useTranslations } from "next-intl";
import { Check, ChevronRight, ExternalLink, Info } from "lucide-react";
import type { ColumnDef } from "@tanstack/react-table";

import { Badge } from "@/components/ui/badge";
import { DataTable } from "@/components/ui/data-table";
import { Markdown } from "@/components/ui/markdown";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import type {
  EvalCitation,
  EvalTranscript,
  ExpectedSource,
  MetricKind,
  SearchHit,
} from "@/lib/eval/types";

export type ResultRowView = {
  id: string;
  query: string;
  variant: "a" | "b";
  metricKind: MetricKind;
  // retrieval family
  pAt1: number | null;
  pAt3: number | null;
  pAt5: number | null;
  mrr: number | null;
  ndcg: number | null;
  judgeScore: number | null;
  judgeReasoning: string | null;
  // answer family (toolflow rows fill these too — final-text grounding)
  citationPrecision: number | null;
  citationRecall: number | null;
  answerScore: number | null;
  answerReasoning: string | null;
  answerText: string | null;
  // toolflow family (assistant arms)
  calledAnyTool: boolean | null;
  knowledgeCalls: number | null;
  routingFirstCorrect: boolean | null;
  routingAnyCorrect: boolean | null;
  extraneousCalls: number | null;
  stepsUsed: number | null;
  transcript: EvalTranscript | null;
  expectedTools: string[];
  noToolExpected: boolean;
  latencyMs: number;
  // raw trace artifacts — surfaced in the detail drawer
  hits: SearchHit[] | null;
  hitIds: string[] | null;
  citations: EvalCitation[] | null;
  expectedSourceIds: string[];
  expectedSources: ExpectedSource[];
  referenceAnswer: string | null;
};

function fmt(value: number | null): string {
  return value != null ? value.toFixed(2) : "—";
}

/** Colour a 0–1 score so a glance reads pass / partial / fail. */
function scoreVariant(score: number): "success" | "warning" | "destructive" {
  if (score >= 0.7) return "success";
  if (score >= 0.4) return "warning";
  return "destructive";
}

export type MetricKey =
  | "pAt1"
  | "mrr"
  | "ndcg"
  | "judge"
  | "citePrec"
  | "citeRec"
  | "answer"
  // toolflow (assistant arms)
  | "toolCallRate"
  | "routing"
  | "noToolCompliance"
  | "extraneous"
  | "steps";

/** A metric label that opens an info popover explaining what the number means. */
export function MetricLabel({ metric }: { metric: MetricKey }) {
  const t = useTranslations("Evaluations.run");
  return (
    <Popover>
      <PopoverTrigger className="text-muted-foreground hover:text-foreground inline-flex w-fit items-center gap-1 text-[10px] tracking-wide uppercase transition-colors">
        {t(`metrics.${metric}`)}
        <Info className="size-3 opacity-50" aria-hidden />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72">
        <PopoverTitle className="font-mono text-[12px]">{t(`metrics.${metric}`)}</PopoverTitle>
        <PopoverDescription className="text-[12px] leading-relaxed">
          {t(`metrics.explain.${metric}`)}
        </PopoverDescription>
      </PopoverContent>
    </Popover>
  );
}

export function ResultsTable({
  rows,
  showVariant,
  showRetrieval,
  showAnswer,
  showToolflow,
  showJudge,
}: {
  rows: ResultRowView[];
  showVariant: boolean;
  showRetrieval: boolean;
  showAnswer: boolean;
  showToolflow: boolean;
  showJudge: boolean;
}) {
  const t = useTranslations("Evaluations.run");

  const num = (
    id: string,
    header: string,
    get: (r: ResultRowView) => number | null,
    width = "w-16",
  ) => ({
    id,
    header,
    cell: ({ row }: { row: { original: ResultRowView } }) => (
      <span className="text-muted-foreground font-mono text-[12px]">{fmt(get(row.original))}</span>
    ),
    meta: { width, align: "right" as const },
  });

  const score = (
    id: string,
    header: string,
    get: (r: ResultRowView) => number | null,
    width = "w-16",
  ) => ({
    id,
    header,
    cell: ({ row }: { row: { original: ResultRowView } }) => {
      const v = get(row.original);
      return v != null ? (
        <Badge variant={scoreVariant(v)} className="font-mono text-[10px]">
          {v.toFixed(2)}
        </Badge>
      ) : (
        <span className="text-muted-foreground font-mono text-[12px]">—</span>
      );
    },
    meta: { width, align: "right" as const },
  });

  const columns: ColumnDef<ResultRowView>[] = [
    {
      id: "query",
      header: t("columns.query"),
      cell: ({ row }) => <QueryCell r={row.original} showJudge={showJudge} />,
    },
    ...(showVariant
      ? [
          {
            id: "variant",
            header: t("columns.variant"),
            cell: ({ row }: { row: { original: ResultRowView } }) => (
              <Badge variant="outline" className="font-mono text-[10px] uppercase">
                {row.original.variant}
              </Badge>
            ),
            meta: { width: "w-24" },
          } satisfies ColumnDef<ResultRowView>,
        ]
      : []),
    ...(showRetrieval
      ? [
          num("pAt1", t("columns.pAt1"), (r) => r.pAt1),
          num("pAt3", t("columns.pAt3"), (r) => r.pAt3),
          num("pAt5", t("columns.pAt5"), (r) => r.pAt5),
          num("mrr", t("columns.mrr"), (r) => r.mrr),
          num("ndcg", t("columns.ndcg"), (r) => r.ndcg, "w-20"),
        ]
      : []),
    ...(showToolflow
      ? [
          {
            id: "routing",
            header: t("columns.routing"),
            cell: ({ row }: { row: { original: ResultRowView } }) => (
              <RoutingCell r={row.original} />
            ),
            meta: { width: "w-24", align: "right" as const },
          } satisfies ColumnDef<ResultRowView>,
          num("extraneous", t("columns.extraneous"), (r) => r.extraneousCalls, "w-24"),
          num("steps", t("columns.steps"), (r) => r.stepsUsed, "w-20"),
        ]
      : []),
    ...(showAnswer || showToolflow
      ? [
          num("citePrec", t("columns.citePrec"), (r) => r.citationPrecision, "w-24"),
          num("citeRec", t("columns.citeRec"), (r) => r.citationRecall, "w-24"),
        ]
      : []),
    ...(showJudge && showRetrieval
      ? [score("judge", t("columns.judge"), (r) => r.judgeScore, "w-24")]
      : []),
    ...(showJudge && (showAnswer || showToolflow)
      ? [score("answer", t("columns.answer"), (r) => r.answerScore, "w-24")]
      : []),
    {
      id: "latency",
      header: t("columns.latency"),
      cell: ({ row }) => (
        <span className="text-muted-foreground font-mono text-[12px]">
          {row.original.latencyMs} ms
        </span>
      ),
      meta: { width: "w-28", align: "right" },
    },
  ];

  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(r) => r.id}
      emptyLabel={t("emptyResults")}
      aria-label={t("title")}
    />
  );
}

/**
 * Query cell — the query text is a trigger that opens the per-question detail
 * drawer. The drawer is always available (even with no judge), since for a
 * retrieval arm the retrieved hits ARE the response an operator needs to review.
 */
function QueryCell({ r, showJudge }: { r: ResultRowView; showJudge: boolean }) {
  const t = useTranslations("Evaluations.run");
  return (
    <Sheet>
      <SheetTrigger
        aria-label={t("detail.viewDetail")}
        className="text-foreground hover:text-brand focus-visible:ring-brand-ring group flex w-full min-w-0 items-start gap-1 rounded text-left text-[12px] transition-colors outline-none focus-visible:ring-2"
      >
        <ChevronRight
          className="text-muted-foreground group-hover:text-brand mt-0.5 size-3.5 shrink-0"
          aria-hidden
        />
        <span className="min-w-0">{r.query}</span>
      </SheetTrigger>
      <ResultDetailSheet r={r} showJudge={showJudge} />
    </Sheet>
  );
}

/** A labelled section heading inside the detail drawer. */
function DetailSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="grid gap-2">
      <h3 className="text-muted-foreground text-[11px] tracking-wide uppercase">{title}</h3>
      {children}
    </section>
  );
}

/** The judge verdict block, shared by retrieval (faithfulness) and answer arms. */
function VerdictBlock({
  title,
  score,
  reasoning,
  failedLabel,
}: {
  title: string;
  score: number | null;
  reasoning: string | null;
  failedLabel: string;
}) {
  const failed = score == null && reasoning != null;
  return (
    <DetailSection title={title}>
      <div className="flex items-center gap-2">
        {score != null ? (
          <Badge variant={scoreVariant(score)} className="font-mono text-[10px]">
            {score.toFixed(2)}
          </Badge>
        ) : failed ? (
          <Badge variant="warning" className="text-[10px]">
            {failedLabel}
          </Badge>
        ) : null}
      </div>
      {reasoning ? (
        <p className="text-muted-foreground text-[12px] leading-relaxed whitespace-pre-wrap">
          {reasoning}
        </p>
      ) : null}
    </DetailSection>
  );
}

/**
 * Per-question trace drawer. Retrieval arms show the ranked hits (marked matched
 * / missed against the question's expected sources) plus the faithfulness judge;
 * answer arms show the generated answer, citations, reference answer, and the
 * answer-quality judge. The score columns in the table stay the scannable index.
 */
function ResultDetailSheet({ r, showJudge }: { r: ResultRowView; showJudge: boolean }) {
  const t = useTranslations("Evaluations.run");
  const isToolflow = r.metricKind === "toolflow";
  // Toolflow rows carry the same answer artifacts (final text, citations,
  // judge) — they share the answer layout, plus the transcript section.
  const isAnswer = r.metricKind === "answer" || isToolflow;
  const expected = new Set(r.expectedSourceIds);
  const retrievedIds = new Set(r.hitIds ?? []);
  const missing = r.expectedSources.filter((s) => !retrievedIds.has(s.id));

  return (
    <SheetContent className="w-full gap-0 overflow-y-auto sm:max-w-xl">
      <SheetHeader className="min-w-0">
        <SheetTitle className="text-[15px] leading-snug font-normal break-words">
          {r.query}
        </SheetTitle>
        <SheetDescription className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11px]">
          <Badge variant="outline" className="text-[10px] uppercase">
            {r.variant}
          </Badge>
          {isAnswer ? (
            <>
              <span>
                {t("metrics.citePrec")} {fmt(r.citationPrecision)}
              </span>
              <span aria-hidden>·</span>
              <span>
                {t("metrics.citeRec")} {fmt(r.citationRecall)}
              </span>
            </>
          ) : (
            <>
              <span>
                {t("metrics.pAt1")} {fmt(r.pAt1)}
              </span>
              <span aria-hidden>·</span>
              <span>
                {t("metrics.mrr")} {fmt(r.mrr)}
              </span>
              <span aria-hidden>·</span>
              <span>
                {t("metrics.ndcg")} {fmt(r.ndcg)}
              </span>
            </>
          )}
          <span aria-hidden>·</span>
          <span>{r.latencyMs} ms</span>
        </SheetDescription>
      </SheetHeader>

      <div className="grid min-w-0 gap-5 px-4 pb-6">
        {isToolflow ? <ToolflowSummary r={r} /> : null}
        {isAnswer ? (
          <>
            {isToolflow && r.transcript ? (
              <DetailSection title={t("detail.transcript")}>
                <TranscriptBlock transcript={r.transcript} />
              </DetailSection>
            ) : null}
            <DetailSection title={t("detail.generatedAnswer")}>
              {r.answerText ? (
                <Markdown className="text-[13px]">{r.answerText}</Markdown>
              ) : (
                <p className="text-muted-foreground text-[12px]">{t("detail.noAnswer")}</p>
              )}
            </DetailSection>

            {r.citations && r.citations.length > 0 ? (
              <DetailSection title={t("detail.citations")}>
                <ol className="grid gap-1.5">
                  {r.citations.map((c) => (
                    <li
                      key={`${c.n}-${c.url}`}
                      className="flex min-w-0 items-baseline gap-2 text-[12px]"
                    >
                      <span className="text-muted-foreground font-mono">[{c.n}]</span>
                      <SourceLink url={c.url} label={c.title ?? c.url} />
                    </li>
                  ))}
                </ol>
              </DetailSection>
            ) : null}

            {r.referenceAnswer ? (
              <DetailSection title={t("detail.referenceAnswer")}>
                <p className="text-muted-foreground text-[12px] leading-relaxed whitespace-pre-wrap">
                  {r.referenceAnswer}
                </p>
              </DetailSection>
            ) : null}

            {showJudge && (r.answerScore != null || r.answerReasoning != null) ? (
              <VerdictBlock
                title={t("verdictTitle")}
                score={r.answerScore}
                reasoning={r.answerReasoning}
                failedLabel={t("judgeFailedLink")}
              />
            ) : null}
          </>
        ) : (
          <>
            <DetailSection title={t("detail.retrievedHits")}>
              {r.hits && r.hits.length > 0 ? (
                <ol className="grid gap-2.5">
                  {r.hits.map((hit, i) => {
                    const matched = expected.has(r.hitIds?.[i] ?? "");
                    return (
                      <li
                        key={r.hitIds?.[i] ?? `${i}-${hit.source_url}`}
                        className={cn(
                          "grid min-w-0 gap-1 rounded-md border p-2.5",
                          matched ? "border-success/40 bg-success/5" : "border-border-subtle",
                        )}
                      >
                        <div className="flex min-w-0 items-start gap-2 text-[12px]">
                          <span className="text-muted-foreground font-mono">{i + 1}</span>
                          {matched ? (
                            <Check
                              className="text-success mt-0.5 size-3.5 shrink-0"
                              aria-label={t("detail.matched")}
                            />
                          ) : null}
                          <SourceLink
                            url={hit.source_url}
                            label={hit.title ?? hit.source_url}
                            className="min-w-0 flex-1 font-medium"
                          />
                          <span className="text-muted-foreground shrink-0 font-mono text-[11px]">
                            {hit.score.toFixed(2)}
                          </span>
                        </div>
                        <p className="text-muted-foreground line-clamp-3 text-[12px] leading-relaxed break-words">
                          {hit.text}
                        </p>
                      </li>
                    );
                  })}
                </ol>
              ) : (
                <p className="text-muted-foreground text-[12px]">{t("detail.noHits")}</p>
              )}
            </DetailSection>

            {missing.length > 0 ? (
              <DetailSection title={t("detail.missingExpected")}>
                <ul className="grid gap-1.5">
                  {missing.map((s) => (
                    <li
                      key={s.id}
                      className="border-warning/40 bg-warning/5 grid gap-0.5 rounded-md border p-2 text-[12px]"
                    >
                      <span className="text-foreground">{s.label}</span>
                      {s.note ? <span className="text-muted-foreground">{s.note}</span> : null}
                    </li>
                  ))}
                </ul>
              </DetailSection>
            ) : null}

            {showJudge && (r.judgeScore != null || r.judgeReasoning != null) ? (
              <VerdictBlock
                title={t("verdictTitle")}
                score={r.judgeScore}
                reasoning={r.judgeReasoning}
                failedLabel={t("judgeFailedLink")}
              />
            ) : null}
          </>
        )}
      </div>
    </SheetContent>
  );
}

/**
 * Routing verdict for a toolflow row: hit (first knowledge call was an
 * expected tool), late (a later call was), miss, or the no-tool verdicts for
 * `noToolExpected` questions. Dash for rows that don't score routing.
 */
function RoutingCell({ r }: { r: ResultRowView }) {
  const t = useTranslations("Evaluations.run");
  const dash = <span className="text-muted-foreground font-mono text-[12px]">—</span>;
  if (r.metricKind !== "toolflow") return dash;
  if (r.noToolExpected) {
    const ok = (r.knowledgeCalls ?? 0) === 0;
    return (
      <Badge variant={ok ? "success" : "destructive"} className="font-mono text-[10px]">
        {ok ? t("routingCell.noToolOk") : t("routingCell.noToolViolated")}
      </Badge>
    );
  }
  if (r.routingFirstCorrect == null) return dash;
  const state = r.routingFirstCorrect ? "hit" : r.routingAnyCorrect ? "late" : "miss";
  return (
    <Badge
      variant={state === "hit" ? "success" : state === "late" ? "warning" : "destructive"}
      className="font-mono text-[10px]"
    >
      {t(`routingCell.${state}`)}
    </Badge>
  );
}

/** Toolflow header block in the drawer: expectation vs the observed call sequence. */
function ToolflowSummary({ r }: { r: ResultRowView }) {
  const t = useTranslations("Evaluations.run");
  const toolCalls = (r.transcript?.items ?? []).filter((i) => i.type === "tool_call");
  return (
    <DetailSection title={t("detail.toolflow")}>
      <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
        <span className="text-muted-foreground">{t("detail.expectedTools")}</span>
        {r.noToolExpected ? (
          <Badge variant="outline" className="font-mono text-[10px]">
            {t("detail.noToolExpected")}
          </Badge>
        ) : r.expectedTools.length > 0 ? (
          r.expectedTools.map((k) => (
            <Badge key={k} variant="outline" className="font-mono text-[10px]">
              {k}
            </Badge>
          ))
        ) : (
          <span className="text-muted-foreground">{t("detail.noExpectation")}</span>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
        <span className="text-muted-foreground">{t("detail.calledTools")}</span>
        {toolCalls.length > 0 ? (
          toolCalls.map((c, i) => (
            <Badge
              key={`${i}-${c.name}`}
              variant={c.toolKind && r.expectedTools.includes(c.toolKind) ? "success" : "outline"}
              className="font-mono text-[10px]"
            >
              {c.name}
            </Badge>
          ))
        ) : (
          <span className="text-muted-foreground">{t("detail.noCalls")}</span>
        )}
      </div>
    </DetailSection>
  );
}

/**
 * The persisted assistant-arm conversation. System prompt and tool results are
 * collapsed (they're long); the call sequence and the model's own text read
 * top-to-bottom so an operator can see WHY a routing metric scored as it did.
 */
function TranscriptBlock({ transcript }: { transcript: EvalTranscript }) {
  const t = useTranslations("Evaluations.run");
  return (
    <div className="grid gap-2">
      {transcript.truncated ? (
        <p className="text-warning text-[11px]">{t("detail.transcriptTruncated")}</p>
      ) : null}
      <ol className="grid gap-2">
        {transcript.items.map((item, i) => (
          <li key={i} className="grid min-w-0 gap-1">
            {item.type === "system" || item.type === "tool_result" ? (
              <details className="border-border-subtle min-w-0 rounded-md border">
                <summary className="text-muted-foreground cursor-pointer px-2.5 py-1.5 font-mono text-[11px]">
                  {item.type === "system"
                    ? t("detail.transcriptSystem")
                    : t("detail.transcriptResult", { tool: item.name })}
                  {item.type === "tool_result" && item.isError ? (
                    <Badge variant="destructive" className="ml-2 text-[10px]">
                      {t("detail.toolError")}
                    </Badge>
                  ) : null}
                </summary>
                <pre className="text-muted-foreground max-h-64 overflow-auto px-2.5 pb-2 text-[11px] leading-relaxed whitespace-pre-wrap">
                  {item.text}
                </pre>
              </details>
            ) : item.type === "user" ? (
              <div className="border-border-subtle bg-surface-muted min-w-0 rounded-md border p-2.5 text-[12px]">
                <span className="text-muted-foreground mr-2 font-mono text-[10px] uppercase">
                  {t("detail.transcriptUser")}
                </span>
                <span className="break-words whitespace-pre-wrap">{item.text}</span>
              </div>
            ) : item.type === "tool_call" ? (
              <div className="flex min-w-0 items-baseline gap-2 px-1 font-mono text-[11px]">
                <Badge variant="outline" className="shrink-0 text-[10px]">
                  {item.name}
                </Badge>
                <span className="text-muted-foreground min-w-0 truncate">{item.args}</span>
              </div>
            ) : (
              <div className="min-w-0 px-1">
                <Markdown className="text-[13px]">{item.text}</Markdown>
              </div>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}

/** A content source link — opens in a new tab with an external-link affordance. */
function SourceLink({ url, label, className }: { url: string; label: string; className?: string }) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(
        "text-brand inline-flex min-w-0 items-baseline gap-1 hover:underline",
        className,
      )}
    >
      <span className="min-w-0 break-words">{label}</span>
      <ExternalLink className="size-3 shrink-0 translate-y-0.5 opacity-60" aria-hidden />
    </a>
  );
}
