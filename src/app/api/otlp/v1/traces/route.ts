/**
 * OTLP/HTTP trace ingest for the built-in telemetry store. Bearer-authed via
 * `OTEL_INGEST_KEY` (see `src/lib/otel/ingest.ts`), listed in
 * `src/lib/api/bearer-bypass-paths.ts` so the edge gate lets it through.
 */
import { handleOtlpIngest } from "@/lib/otel/ingest";

export async function POST(request: Request): Promise<Response> {
  return handleOtlpIngest(request, "traces");
}
