import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { Link } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { requireCan } from "@/lib/auth/authz";
import { getOtelTraceLogs, getOtelTraceSpans, severityBucket } from "@/lib/otel/store";
import { LogsTable, type LogTableRow } from "../../logs-table";
import { TraceSpansTable, type TraceSpanRow } from "./trace-spans-table";

export const dynamic = "force-dynamic";

/** W3C trace id as stored: lowercase hex. Anything else can't match a row. */
const TRACE_ID_RE = /^[0-9a-f]{1,64}$/;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Observability");
  return { title: t("trace.metaTitle") };
}

export default async function TracePage({ params }: { params: Promise<{ traceId: string }> }) {
  await requireCan("read", "Health");
  const { traceId } = await params;
  if (!TRACE_ID_RE.test(traceId)) notFound();

  const [t, spans, logs] = await Promise.all([
    getTranslations("Observability"),
    getOtelTraceSpans(traceId),
    getOtelTraceLogs(traceId),
  ]);
  if (spans.length === 0 && logs.length === 0) notFound();

  const spanRows: TraceSpanRow[] = spans.map((s) => ({
    spanId: s.spanId,
    name: s.name,
    kind: s.kind,
    service: s.service,
    startedAt: s.startedAt,
    durationMs: s.durationMs,
    statusCode: s.statusCode,
    statusMessage: s.statusMessage,
    attributes: s.attributes,
    events: s.events,
    depth: s.depth,
  }));
  const logRows: LogTableRow[] = logs.map((r) => ({
    ...r,
    // Already on the trace page — drop the per-row trace link.
    traceId: null,
    severity: severityBucket(r.severityNumber),
  }));

  return (
    <div className="grid gap-4">
      <PageHeader
        title={t("trace.title")}
        subtitle={<span className="font-mono text-[12px]">{traceId}</span>}
        action={
          <Button
            variant="outline"
            size="sm"
            nativeButton={false}
            render={<Link href="/observability?view=traces" />}
          >
            <ArrowLeft aria-hidden />
            {t("trace.back")}
          </Button>
        }
      />

      <section className="grid gap-2">
        <h2 className="text-foreground text-sm font-medium">
          {t("trace.spansHeading", { count: spanRows.length })}
        </h2>
        <TraceSpansTable rows={spanRows} />
      </section>

      {logRows.length > 0 ? (
        <section className="grid gap-2">
          <h2 className="text-foreground text-sm font-medium">
            {t("trace.logsHeading", { count: logRows.length })}
          </h2>
          <LogsTable rows={logRows} />
        </section>
      ) : null}
    </div>
  );
}
