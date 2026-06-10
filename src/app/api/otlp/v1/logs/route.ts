/** OTLP/HTTP log ingest for the built-in telemetry store — see ../traces/route.ts. */
import { handleOtlpIngest } from "@/lib/otel/ingest";

export async function POST(request: Request): Promise<Response> {
  return handleOtlpIngest(request, "logs");
}
