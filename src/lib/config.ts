import { z } from "zod";

const ConfigSchema = z.object({
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  APP_ENCRYPTION_KEY: z
    .string()
    .min(1, "APP_ENCRYPTION_KEY is required (32 raw bytes, base64-encoded)")
    .refine(
      (v) => {
        try {
          return Buffer.from(v, "base64").length === 32;
        } catch {
          return false;
        }
      },
      { message: "APP_ENCRYPTION_KEY must decode to exactly 32 bytes" },
    ),
  ADMIN_SECRET: z.string().min(16, "ADMIN_SECRET should be at least 16 chars"),
  PUBLIC_BASE_URL: z.url().default("http://localhost:3001"),

  // ---- S3-compatible object storage for uploaded files ----
  // Endpoint of the S3-compatible service. Examples:
  //   AWS:        https://s3.us-east-1.amazonaws.com
  //   R2:         https://<account>.r2.cloudflarestorage.com
  //   MinIO dev:  http://minio:9000
  S3_ENDPOINT: z.url(),
  S3_REGION: z.string().default("us-east-1"),
  S3_BUCKET: z.string().min(1),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: z.string().min(1),
  /** MinIO + path-style hosters need this true. AWS works either way. */
  S3_FORCE_PATH_STYLE: z.coerce.boolean().default(true),
  /** Per-upload byte cap. Default 50 MB; operators with bigger files bump via env. */
  MAX_UPLOAD_BYTES: z.coerce
    .number()
    .int()
    .min(1)
    .default(50 * 1024 * 1024),

  /**
   * TTL for rows in the generic staging tier (`POST /api/uploads`). Bytes
   * land in `staged_file` and are consumed by `ingest_urls` (one-shot
   * delete). Anything not consumed within the TTL is purged by the
   * `cleanupExpiredStagedFiles` job. Default 24h.
   */
  STAGED_FILE_TTL_HOURS: z.coerce.number().int().min(1).default(24),

  // ---- OpenTelemetry (Phase 2 observability) ----
  // Master switch. Off in tests; flip to "true" in docker-compose / prod
  // and point OTEL_EXPORTER_OTLP_ENDPOINT at a collector or backend.
  // The SDK is only registered when this is "true"; otherwise every
  // trace.getActiveSpan() call site hits the noop tracer and is free.
  OTEL_ENABLED: z.coerce.boolean().default(false),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.url().default("http://localhost:4318"),
  // Comma-separated `key=value` pairs for backends needing auth headers
  // (e.g. Honeycomb's `x-honeycomb-team`, Grafana Cloud Basic auth).
  OTEL_EXPORTER_OTLP_HEADERS: z.string().optional(),
  OTEL_SERVICE_NAME: z.string().default("eneo-knowledge"),
  OTEL_DEPLOYMENT_ENVIRONMENT: z.string().default("production"),
  // Set to "true" to surface the OTel SDK's internal diagnostic logs at DEBUG.
  OTEL_DEBUG: z.coerce.boolean().default(false),
});

export type Config = z.infer<typeof ConfigSchema>;

let cached: Config | null = null;

export function loadConfig(): Config {
  if (cached) return cached;
  cached = ConfigSchema.parse(process.env);
  return cached;
}
