/**
 * Is plane-2 (Langfuse) trace export actually live for this deployment?
 *
 * Mirrors the gate in `buildLangfuseProcessor` (src/lib/otel/bootstrap.ts):
 * the processor is registered only when `OTEL_ENABLED` is on AND the three
 * server-side Langfuse credentials are present. This is a read-only view of the
 * same condition for status surfaces (the dashboard) — it does not register
 * anything. `host` is the browser-facing URL for deep-links, when configured.
 */
import { loadConfig } from "@/lib/config";

export type LangfuseStatus = {
  enabled: boolean;
  host: string | null;
  environment: string;
};

export function langfuseExportStatus(): LangfuseStatus {
  const cfg = loadConfig();
  const hasKeys = Boolean(
    process.env.LANGFUSE_PUBLIC_KEY &&
    process.env.LANGFUSE_SECRET_KEY &&
    (process.env.LANGFUSE_BASEURL ?? process.env.LANGFUSE_BASE_URL),
  );
  return {
    enabled: cfg.OTEL_ENABLED && hasKeys,
    host: cfg.LANGFUSE_HOST ?? null,
    environment: cfg.OTEL_DEPLOYMENT_ENVIRONMENT,
  };
}
