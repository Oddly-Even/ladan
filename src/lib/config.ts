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
   * Slug of the default file-workbench MCP server to route `/api/files`
   * uploads to when the caller authenticates with ADMIN_SECRET and does
   * NOT supply an `X-Mcp-Server` header. Lets storage-less hosts (e.g.
   * eneo) configure a single `FILE_STORAGE_URL` + `FILE_STORAGE_BEARER`
   * without knowing about MCP server identity. Unset ⇒ admin-bearer
   * uploads without `X-Mcp-Server` are rejected with 400.
   */
  FILE_STORAGE_DEFAULT_SERVER_SLUG: z.string().min(1).optional(),
});

export type Config = z.infer<typeof ConfigSchema>;

let cached: Config | null = null;

export function loadConfig(): Config {
  if (cached) return cached;
  cached = ConfigSchema.parse(process.env);
  return cached;
}
