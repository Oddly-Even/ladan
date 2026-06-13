/**
 * Tabular ingest path — sibling of `processFileIngest` for files whose MIME
 * lives in the tabular registry. Skips chunking and embedding entirely;
 * caches schema + sample rows + a pointer to the CSV blob in
 * `uploaded_file.tabular_metadata` so the `inspect_table` tool can answer
 * without re-parsing and the `query_table` tool can hand DuckDB the right
 * file to attach.
 *
 * Two kinds today:
 *   - **csv**  — single sheet named "Sheet1"; `sheetStorageKey` reuses the
 *                file's own S3 key (no conversion needed).
 *   - **xlsx** — one sheet per non-empty worksheet. Each worksheet is
 *                converted to CSV via ExcelJS at ingest time and stored as
 *                a sibling object under `<file>/sheets/<idx>-<slug>.csv`.
 *                DuckDB queries pure CSV downstream — no XLSX dependency on
 *                the hot path.
 *
 * On failure: marks `failed` with a truncated error message and rethrows so
 * BullMQ records the job failure.
 */
import { createHash } from "node:crypto";
import { writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { uploadedFile } from "@/lib/db/schema";
import { logger } from "@/lib/logger";
import { slugifyName } from "@/lib/mcp/tools/session-files/file-ref";
import { loadUploadedFile, updateFileStatus } from "@/lib/files/uploaded-files";
import { s3GetBuffer, s3Storage, storageKeyForSheetCsv } from "@/lib/files/storage";
import { describeCsv, describeParquet } from "./duckdb";
import { getTabularKind } from "./index";
import { convertXlsxToCsvSheets } from "./xlsx-to-csv";
import type { TabularMetadata } from "./types";

/**
 * Drive a tabular file from `queued` to `ready` by extracting schema + sample
 * via DuckDB. Branches on `getTabularKind`:
 *   - csv  → describe directly
 *   - xlsx → convert to per-sheet CSVs, upload each, describe each
 *
 * Idempotent on `ready`. Throws on unexpected MIME (caller should have
 * routed via `getTabularKind` first) and on any downstream failure (after
 * marking the row `failed`).
 */
export async function processTabularIngest(uploadedFileId: string): Promise<void> {
  const log = logger.child({ uploadedFileId, ingest: "tabular" });

  const file = await loadUploadedFile(uploadedFileId);
  if (!file) {
    log.warn("file row missing; skipping tabular ingest");
    return;
  }
  if (file.status === "ready") {
    log.info("file already ready; skipping tabular ingest");
    return;
  }

  const kind = getTabularKind(file.mimeType);
  if (kind === null) {
    throw new Error(`processTabularIngest called with non-tabular mime: ${file.mimeType}`);
  }
  if (!file.contentHash) {
    throw new Error(`tabular ingest requires content_hash on ${file.id}`);
  }

  await updateFileStatus(file.id, { status: "processing" });

  try {
    const metadata =
      kind === "csv"
        ? await ingestCsv(file)
        : kind === "parquet"
          ? await ingestParquet(file)
          : await ingestXlsx(file);

    await db
      .update(uploadedFile)
      .set({
        status: "ready",
        tabularMetadata: metadata,
        processedAt: new Date(),
        error: null,
      })
      .where(eq(uploadedFile.id, file.id));

    log.info(
      {
        kind,
        sheets: metadata.sheets.length,
        totalRows: metadata.sheets.reduce((n, s) => n + s.rowCount, 0),
      },
      "tabular ingest completed",
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await updateFileStatus(file.id, { status: "failed", error: message });
    log.error({ err }, "tabular ingest failed");
    throw err;
  }
}

type UploadedRow = NonNullable<Awaited<ReturnType<typeof loadUploadedFile>>>;

/**
 * CSV path: fetch bytes, write to a local temp file, run `DESCRIBE` against
 * `read_csv_auto`. `sheetStorageKey` reuses the file's own S3 key — there's
 * only ever one sheet for CSV.
 */
async function ingestCsv(file: UploadedRow): Promise<TabularMetadata> {
  const tmpPath = await stageS3ToTmp(file.storageKey);
  const described = await describeCsv(tmpPath);
  if (described.columns.length === 0) {
    throw new Error("CSV has no parseable columns");
  }
  return {
    kind: "csv",
    sheets: [
      {
        name: "Sheet1",
        columns: described.columns,
        rowCount: described.rowCount,
        rejectedRows: described.rejectedRows,
        sheetStorageKey: file.storageKey,
        sampleRows: described.sampleRows,
      },
    ],
  };
}

/**
 * Parquet path: stage the bytes locally and describe via DuckDB's native
 * `read_parquet`. One sheet (Parquet has no sheet concept); `sheetStorageKey`
 * reuses the file's own S3 key, and the query path reads it with `read_parquet`.
 * Self-describing, so there is no parse step and never any rejected rows.
 */
async function ingestParquet(file: UploadedRow): Promise<TabularMetadata> {
  const tmpPath = await stageS3ToTmp(file.storageKey);
  const described = await describeParquet(tmpPath);
  if (described.columns.length === 0) {
    throw new Error("Parquet file has no columns");
  }
  return {
    kind: "parquet",
    sheets: [
      {
        name: "Sheet1",
        columns: described.columns,
        rowCount: described.rowCount,
        rejectedRows: 0,
        sheetStorageKey: file.storageKey,
        sampleRows: described.sampleRows,
      },
    ],
  };
}

/**
 * XLSX path: read the workbook with ExcelJS, convert each non-empty
 * worksheet to a CSV blob, upload each blob to S3 as a sibling object,
 * then describe each via DuckDB. The original .xlsx stays at `file.storageKey`
 * for archival; the per-sheet CSVs are what `query_table` actually reads.
 */
async function ingestXlsx(file: UploadedRow): Promise<TabularMetadata> {
  const xlsxBytes = await s3GetBuffer(file.storageKey);
  const sheets = await convertXlsxToCsvSheets(xlsxBytes);
  if (sheets.length === 0) {
    throw new Error("XLSX has no non-empty worksheets");
  }

  const out: TabularMetadata["sheets"] = [];
  for (let i = 0; i < sheets.length; i++) {
    const { name, csv } = sheets[i]!;
    const sheetStorageKey = storageKeyForSheetCsv(file.storageKey, i, slugifyName(name));
    await s3Storage().put(sheetStorageKey, csv, "text/csv");

    const tmpPath = await stageBufferToTmp(csv, sheetStorageKey);
    const described = await describeCsv(tmpPath);
    if (described.columns.length === 0) {
      throw new Error(`XLSX sheet '${name}' has no parseable columns`);
    }
    out.push({
      name,
      columns: described.columns,
      rowCount: described.rowCount,
      rejectedRows: described.rejectedRows,
      sheetStorageKey,
      sampleRows: described.sampleRows,
    });
  }
  return { kind: "xlsx", sheets: out };
}

const TABULAR_INGEST_TMP_DIR = join(tmpdir(), "ladan-tabular-ingest");

/** Pull bytes from S3 to a temp file under `os.tmpdir()` so DuckDB can read them. */
async function stageS3ToTmp(storageKey: string): Promise<string> {
  const bytes = await s3GetBuffer(storageKey);
  return stageBufferToTmp(bytes, storageKey);
}

async function stageBufferToTmp(bytes: Buffer, cacheKey: string): Promise<string> {
  await mkdir(TABULAR_INGEST_TMP_DIR, { recursive: true });
  // Use a stable name derived from the S3 key so concurrent ingests of
  // different sheets don't collide. The hash is purely for path-safety,
  // not security.
  const hash = createHash("sha256").update(cacheKey).digest("hex").slice(0, 32);
  const path = join(TABULAR_INGEST_TMP_DIR, `${hash}.csv`);
  await writeFile(path, bytes);
  return path;
}
