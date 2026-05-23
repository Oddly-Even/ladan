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

  // ---- OAuth 2.1 resource server (MCP authorization) ----
  // Identity provider that issues JWTs Ladan will accept on oauth-mode MCP
  // servers. When unset, oauth-mode servers cannot be used — the boot
  // validator (src/lib/auth/oauth/boot.ts) refuses startup if any oauth
  // rows exist while this is missing. Static-bearer servers remain
  // unaffected when this is unset.
  OAUTH_ISSUER: z.url().optional(),
  // Override for the JWKS URL. Common case in containerized dev: the IdP
  // has two hostnames — a canonical one in the JWT's `iss` claim (e.g.
  // `http://keycloak.orb.local:8090`) and a backchannel hostname reachable
  // from inside the server's container network (e.g. port 8080 on the
  // same host). Without an override, discovery would walk from
  // `${OAUTH_ISSUER}/.well-known/openid-configuration` against the
  // canonical URL, which the server can't reach. Set this to the
  // backchannel JWKS URL while leaving `OAUTH_ISSUER` on the canonical
  // one — `iss` validation still matches byte-for-byte, but key fetching
  // hits the reachable network. Also covers air-gapped deployments and
  // non-OIDC OAuth servers that don't expose discovery at all. See
  // docs/oauth.md for the full pattern.
  OAUTH_JWKS_URI: z.url().optional(),
  // Optional global audience override. When unset, the expected `aud` for
  // an oauth-mode server is derived per-resource:
  //   `${PUBLIC_BASE_URL}/mcp/${slug}`
  // matching RFC 8707 / MCP spec.
  OAUTH_AUDIENCE: z.string().min(1).optional(),
  // Space-delimited (RFC 6749) default scopes that every oauth-mode server
  // inherits unless its `required_scopes` column overrides. Empty string =
  // no default. Per-server `required_scopes` semantics:
  //   NULL → inherit this default
  //   [] → explicit "no scope check" override
  //   [...] → replace the default (not additive)
  OAUTH_DEFAULT_SCOPES: z
    .string()
    .default("")
    .transform((s) =>
      s
        .split(/\s+/)
        .map((t) => t.trim())
        .filter((t) => t.length > 0),
    ),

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
  OTEL_SERVICE_NAME: z.string().default("ladan"),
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

/** Test seam — drop the memoized config so a follow-up `loadConfig()` re-reads env. */
export function _resetConfigCache(): void {
  cached = null;
}
