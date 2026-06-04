/**
 * Authoritative S3 footprint for the platform-storage meter.
 *
 * Delegates to the `measure()` capability on the `FileStorage` abstraction
 * (`src/lib/files/storage.ts`), which walks the bucket with a paginated
 * `ListObjectsV2`. This is the slow, exact figure — only the periodic
 * `storage-sweep` worker job calls it; request paths read the last value out
 * of the most-recent `storage_metric_snapshot` row instead.
 */
import { s3Storage } from "@/lib/files/storage";

export type S3Footprint = { s3Bytes: number; s3ObjectCount: number };

export async function measureS3(): Promise<S3Footprint> {
  const { totalBytes, objectCount } = await s3Storage().measure();
  return { s3Bytes: totalBytes, s3ObjectCount: objectCount };
}
