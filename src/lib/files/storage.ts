/**
 * Thin abstraction over an S3-compatible object store. Production deployments
 * point `S3_ENDPOINT` at AWS S3, Cloudflare R2, Backblaze B2, etc.; the dev
 * environment uses MinIO. The same `@aws-sdk/client-s3` client works for all.
 *
 * Only the four operations the upload pipeline needs are exposed. Presigned
 * URLs are kept as an optional capability for v2 — v1 always proxies downloads
 * through the route handler.
 */
import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import type { Readable } from "node:stream";
import { loadConfig } from "@/lib/config";

export type FileStorage = {
  put(key: string, body: Buffer, mimeType: string): Promise<void>;
  /**
   * Returns a Node `Readable` stream. The caller is responsible for piping
   * it to its destination (HTTP response, write-to-buffer, etc).
   */
  get(key: string): Promise<Readable>;
  delete(key: string): Promise<void>;
  /**
   * Walk the entire bucket and sum object sizes + counts. Used by the
   * platform-storage meter (`src/lib/storage-metrics/**`). This is an
   * authoritative-but-expensive `ListObjectsV2` scan (paginated, 1000 keys per
   * page) — only the periodic `storage-sweep` worker job calls it, never a
   * request path.
   */
  measure(): Promise<{ totalBytes: number; objectCount: number }>;
};

let cached: { client: S3Client; storage: FileStorage } | null = null;

function buildClient(): { client: S3Client; bucket: string } {
  const cfg = loadConfig();
  const client = new S3Client({
    endpoint: cfg.S3_ENDPOINT,
    region: cfg.S3_REGION,
    forcePathStyle: cfg.S3_FORCE_PATH_STYLE,
    credentials: {
      accessKeyId: cfg.S3_ACCESS_KEY_ID,
      secretAccessKey: cfg.S3_SECRET_ACCESS_KEY,
    },
  });
  return { client, bucket: cfg.S3_BUCKET };
}

/** Singleton accessor — first call builds + caches; subsequent calls return the same instance. */
export function s3Storage(): FileStorage {
  if (cached) return cached.storage;

  const { client, bucket } = buildClient();

  const storage: FileStorage = {
    async put(key, body, mimeType) {
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: body,
          ContentType: mimeType,
        }),
      );
    },

    async get(key) {
      const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      if (!result.Body) throw new Error(`s3 object missing body: ${key}`);
      // The SDK's StreamingBlobPayloadOutputTypes is a Node Readable when run
      // under the Node/Bun runtime — narrow to that for the caller.
      return result.Body as Readable;
    },

    async delete(key) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    },

    async measure() {
      let totalBytes = 0;
      let objectCount = 0;
      let continuationToken: string | undefined;
      do {
        const page = await client.send(
          new ListObjectsV2Command({ Bucket: bucket, ContinuationToken: continuationToken }),
        );
        for (const obj of page.Contents ?? []) {
          totalBytes += obj.Size ?? 0;
          objectCount += 1;
        }
        // `NextContinuationToken` is only present while `IsTruncated` is true.
        continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (continuationToken);
      return { totalBytes, objectCount };
    },
  };

  cached = { client, storage };
  return storage;
}

/**
 * Convenience helper: read an S3 object fully into a Buffer. Useful for the
 * ingestion worker that needs the whole file in memory to hand to the
 * extractor (PDFs + DOCX libs both want a Buffer rather than a stream).
 */
export async function s3GetBuffer(key: string): Promise<Buffer> {
  const stream = await s3Storage().get(key);
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

/**
 * Convention: `collections/{collectionId}/files/{fileId}/{filename}`. The
 * filename is cosmetic — lookups use `uploaded_file.storage_key`.
 */
export function storageKeyForFile(collectionId: string, fileId: string, filename: string): string {
  // Sanitize the filename component minimally — strip path separators and
  // control chars but keep readability for operators browsing the bucket.
  const safeName = filename.replace(/[/\\\x00-\x1f]/g, "_").slice(0, 200);
  return `collections/${collectionId}/files/${fileId}/${safeName}`;
}

/**
 * Convention for MCP-owned (file-workbench) uploads:
 * `mcp/{mcpServerId}/{mcpSessionId}/{fileId}/{filename}`. Keeps file-workbench
 * objects in their own bucket subtree for ops visibility and lifecycle rules.
 */
export function storageKeyForMcpFile(
  mcpServerId: string,
  mcpSessionId: string,
  fileId: string,
  filename: string,
): string {
  const safeName = filename.replace(/[/\\\x00-\x1f]/g, "_").slice(0, 200);
  const safeSession = mcpSessionId.replace(/[/\\\x00-\x1f]/g, "_").slice(0, 128);
  return `mcp/${mcpServerId}/${safeSession}/${fileId}/${safeName}`;
}

/**
 * Convention for staged (pre-ingestion) uploads: `staged/{id}/{filename}`.
 * No MCP server / session scope — staging is a generic bytes-on-the-shelf
 * tier, consumed by `ingest_urls` into the MCP-scoped layer.
 */
export function storageKeyForStagedFile(id: string, filename: string): string {
  const safeName = filename.replace(/[/\\\x00-\x1f]/g, "_").slice(0, 200);
  return `staged/${id}/${safeName}`;
}

/** Map an image MIME type to a file extension for cosmetic S3 key readability. */
export function extForImageMime(mimeType: string): string {
  switch (mimeType) {
    case "image/png":
      return "png";
    case "image/jpeg":
      return "jpg";
    case "image/gif":
      return "gif";
    case "image/webp":
      return "webp";
    case "image/svg+xml":
      return "svg";
    default:
      return "bin";
  }
}

/**
 * Key for an image asset extracted from a document. Sits as a content-addressed
 * sibling of the owning file's object, mirroring `storageKeyForSheetCsv`:
 * `{parentDir}/assets/{hash}.{ext}`. Deriving from the parent key means
 * collection-scoped (`collections/{cid}/files/{fileId}/…`) and MCP-scoped
 * (`mcp/{srv}/{ses}/{fileId}/…`) files get the right subtree with no branching.
 */
export function storageKeyForAsset(
  parentStorageKey: string,
  assetHashHex: string,
  mimeType: string,
): string {
  const lastSlash = parentStorageKey.lastIndexOf("/");
  const dir = lastSlash >= 0 ? parentStorageKey.slice(0, lastSlash) : parentStorageKey;
  return `${dir}/assets/${assetHashHex}.${extForImageMime(mimeType)}`;
}

/**
 * Per-sheet CSV key for an XLSX upload. Sits as a sibling of the file's
 * own object: `mcp/{srv}/{ses}/{fileId}/{filename}.xlsx` →
 * `mcp/{srv}/{ses}/{fileId}/sheets/{idx}-{slug}.csv`. Index-prefix the slug
 * so two sheets that slugify to the same string get unique keys ("Q3 Sales"
 * + "Q3-Sales" both → "q3-sales" but as "0-q3-sales.csv" + "1-q3-sales.csv").
 */
export function storageKeyForSheetCsv(
  parentStorageKey: string,
  index: number,
  sheetSlug: string,
): string {
  const lastSlash = parentStorageKey.lastIndexOf("/");
  const dir = lastSlash >= 0 ? parentStorageKey.slice(0, lastSlash) : parentStorageKey;
  const safeSlug = sheetSlug.replace(/[/\\\x00-\x1f]/g, "_").slice(0, 80);
  return `${dir}/sheets/${index}-${safeSlug}.csv`;
}
