/**
 * OTLP/HTTP metric ingest — accepted and discarded (the SDK exports all three
 * signals to one endpoint; a 404 would put the metric reader into a permanent
 * retry loop). See the metrics note in `src/lib/otel/ingest.ts`.
 */
import { handleOtlpIngest } from "@/lib/otel/ingest";

export async function POST(request: Request): Promise<Response> {
  return handleOtlpIngest(request, "metrics");
}
