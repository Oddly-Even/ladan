"use client";

import { ExternalLink, FileText } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import type { SessionCall } from "@/lib/sessions/queries";

/**
 * Per-call timeline for one session — the lightweight retrieval chain: the
 * question, which tool ran, which sources came back, how grounded it was, and
 * the result. The answer prose itself is not stored here; the "full trace" link
 * (present when Langfuse is configured) opens it in Langfuse.
 */
export function SessionDetail({ calls }: { calls: SessionCall[] }) {
  const t = useTranslations("Sessions");
  const format = useFormatter();

  return (
    <ol className="grid gap-3">
      {calls.map((call) => (
        <li key={call.id}>
          <Card className="grid gap-3 px-4 py-3.5">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <Badge variant="neutral" className="font-mono text-[11px]">
                {t(`toolKind.${call.toolKind}`)}
              </Badge>
              {call.result === "error" ? (
                <Badge variant="destructive" className="w-fit">
                  {t("result.error")}
                </Badge>
              ) : null}
              <span className="text-muted-foreground font-mono text-[11px]">
                {format.dateTime(new Date(call.ts), { dateStyle: "short", timeStyle: "medium" })}
              </span>
              {call.traceUrl ? (
                <a
                  href={call.traceUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-muted-foreground hover:text-foreground ml-auto inline-flex items-center gap-1 text-[11px] underline-offset-4 hover:underline"
                >
                  {t("openTrace")}
                  <ExternalLink className="size-3" />
                </a>
              ) : null}
            </div>

            <p className="text-foreground text-[13px] leading-relaxed">{call.queryText}</p>

            <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
              {call.collectionName ? (
                <span>{t("meta.collection", { name: call.collectionName })}</span>
              ) : null}
              <span>{t("meta.hits", { count: call.hitCount })}</span>
              {call.topScore !== null ? (
                <span>
                  {t("meta.topScore", {
                    score: format.number(call.topScore, { maximumFractionDigits: 3 }),
                  })}
                </span>
              ) : null}
              {call.groundedness !== null ? (
                <span>
                  {t("meta.groundedness", {
                    score: format.number(call.groundedness, {
                      style: "percent",
                      maximumFractionDigits: 0,
                    }),
                  })}
                </span>
              ) : null}
            </div>

            {call.retrieved && call.retrieved.length > 0 ? (
              <div className="border-border grid gap-1.5 rounded-md border px-3 py-2.5">
                <span className="text-muted-foreground text-[10px] font-medium tracking-wider uppercase">
                  {t("retrievedHeading")}
                </span>
                <ul className="grid gap-1">
                  {call.retrieved.map((src, i) => (
                    <li key={`${call.id}:${i}`} className="flex items-start gap-1.5">
                      <FileText
                        className="text-muted-foreground mt-0.5 size-3 shrink-0"
                        strokeWidth={1.5}
                      />
                      <a
                        href={src.sourceUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-foreground hover:text-brand min-w-0 truncate text-[12px] underline-offset-4 hover:underline"
                        title={src.sourceUrl}
                      >
                        {src.title ?? src.sourceUrl}
                      </a>
                      {src.score !== null ? (
                        <span className="text-faint ml-auto shrink-0 text-[11px] tabular-nums">
                          {format.number(src.score, { maximumFractionDigits: 3 })}
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </Card>
        </li>
      ))}
    </ol>
  );
}
