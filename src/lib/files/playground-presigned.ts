/**
 * Playground helper: upload a file to a transient bucket prefix and mint
 * a short-lived presigned GET URL. Lets the Test dialog mimic the
 * production flow (host uploads to its bucket, mints a signed URL, hands
 * URL to the MCP `ingest_url` tool) without standing up a separate host.
 *
 * The uploaded object lives at `playground-transient/{id}/{filename}` in
 * the same MinIO/S3 bucket the rest of the app uses. The presigned URL
 * expires in `PLAYGROUND_PRESIGNED_TTL_S` (default 5 min). Operators
 * can manually clean the prefix via the bucket lifecycle if needed.
 */
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { loadConfig } from "@/lib/config";

const PLAYGROUND_PREFIX = "playground-transient";
const DEFAULT_TTL_SECONDS = 300;

let cachedClient: { client: S3Client; bucket: string; presignBaseUrl?: string } | null = null;

function client() {
  if (cachedClient) return cachedClient;
  const cfg = loadConfig();
  const s3 = new S3Client({
    endpoint: cfg.S3_ENDPOINT,
    region: cfg.S3_REGION,
    forcePathStyle: cfg.S3_FORCE_PATH_STYLE,
    credentials: {
      accessKeyId: cfg.S3_ACCESS_KEY_ID,
      secretAccessKey: cfg.S3_SECRET_ACCESS_KEY,
    },
  });
  cachedClient = {
    client: s3,
    bucket: cfg.S3_BUCKET,
    presignBaseUrl: process.env.S3_PRESIGN_BASE_URL || undefined,
  };
  return cachedClient;
}

export type PlaygroundUploadResult = {
  url: string;
  expiresAt: string;
  storageKey: string;
};

/**
 * Upload bytes to the transient prefix + return a presigned GET URL.
 * @param file source file from the playground dialog
 * @param ttlSeconds optional override (default 300s)
 */
export async function uploadAndPresignForPlayground(
  file: File,
  ttlSeconds: number = DEFAULT_TTL_SECONDS,
): Promise<PlaygroundUploadResult> {
  const { client: s3, bucket, presignBaseUrl } = client();
  const id = crypto.randomUUID();
  const safeName = file.name.replace(/[/\\\x00-\x1f]/g, "_").slice(0, 200);
  const storageKey = `${PLAYGROUND_PREFIX}/${id}/${safeName}`;
  const mime = file.type || "application/octet-stream";

  const bytes = Buffer.from(await file.arrayBuffer());
  await s3.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: storageKey,
      Body: bytes,
      ContentType: mime,
    }),
  );

  let url = await getSignedUrl(s3, new GetObjectCommand({ Bucket: bucket, Key: storageKey }), {
    expiresIn: ttlSeconds,
  });

  // The presigned URL embeds the S3 endpoint host the SDK was configured
  // with — `minio:9000` in dev. From the MCP server's POV that's reachable;
  // for operators visiting the playground from a browser at `localhost`,
  // it isn't. `S3_PRESIGN_BASE_URL` lets dev rewrite the host. Production
  // typically has a public S3/R2 endpoint and doesn't need this.
  if (presignBaseUrl) {
    try {
      const original = new URL(url);
      const base = new URL(presignBaseUrl);
      original.protocol = base.protocol;
      original.host = base.host;
      url = original.toString();
    } catch {
      // leave original url on parse failure
    }
  }

  return {
    url,
    expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
    storageKey,
  };
}
