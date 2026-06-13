/**
 * Build the upload `File` for one pulled dataset file. Split out from the
 * pull-job handler so it can be unit-tested without dragging in the DB / S3
 * import chain (the handler validates deployment config at import time).
 *
 * Dataset providers always emit CSV. When a source opts into Parquet storage
 * (`storeAs: "parquet"`), the CSV is converted to a typed, compressed, columnar
 * Parquet here — with a `.parquet` name and content type so ingest routes it to
 * the Parquet path. The upsert identity (`externalId`) is unchanged, so flipping
 * a source to Parquet just replaces its files in place on the next pull.
 */
import { csvToParquet } from "@/lib/files/tabular/duckdb";
import { PARQUET_MIME_TYPE } from "@/lib/files/tabular";
import type { DatasetPullFile } from "@/lib/source-catalog/providers/types";

export async function datasetUploadFile(
  file: DatasetPullFile,
  storeAsParquet: boolean,
): Promise<File> {
  if (!storeAsParquet) {
    return new File([new Uint8Array(file.csv)], file.fileName, { type: "text/csv" });
  }
  const parquet = await csvToParquet(file.csv);
  const name = file.fileName.replace(/\.csv$/i, "") + ".parquet";
  return new File([new Uint8Array(parquet)], name, { type: PARQUET_MIME_TYPE });
}
