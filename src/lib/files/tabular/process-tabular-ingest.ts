/**
 * Tabular ingest path — sibling of `processFileIngest` for files whose MIME
 * lives in the tabular registry. Skips chunking and embedding entirely;
 * caches schema + sample rows + a pointer to the CSV blob in
 * `uploaded_file.tabular_metadata` so the `inspect_table` tool can answer
 * without re-parsing and the `query_table` tool can hand DuckDB the right
 * file to attach.
 *
 * Phase 1: CSV only — one "Sheet1" sheet whose `sheetStorageKey` is the
 * file's own storageKey. Phase 2 will branch on `xlsx` to convert workbooks
 * into per-sheet CSVs at this point.
 *
 * On failure: marks `failed` with a truncated error message and rethrows so
 * BullMQ records the job failure.
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { uploadedFile } from "@/lib/db/schema";
import { logger } from "@/lib/logger";
import { loadUploadedFile, updateFileStatus } from "@/lib/files/uploaded-files";
import { describeCsv, materializeCsvFromS3 } from "./duckdb";
import { getTabularKind } from "./index";
import type { TabularMetadata } from "./types";

/**
 * Drive a CSV (Phase 1) tabular file from `queued` to `ready` by extracting
 * schema + sample via DuckDB. Idempotent on `ready`. Throws on unexpected
 * MIME (caller should have routed via `getTabularKind` first) and on any
 * downstream failure (after marking the row `failed`).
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
  if (kind !== "csv") {
    // XLSX lands in Phase 2; today the registry only maps text/csv.
    throw new Error(`tabular kind '${kind}' not yet implemented`);
  }
  if (!file.contentHash) {
    throw new Error(`tabular ingest requires content_hash on ${file.id}`);
  }

  await updateFileStatus(file.id, { status: "processing" });

  try {
    const contentHashHex = file.contentHash.toString("hex");
    const csvPath = await materializeCsvFromS3(file.storageKey, contentHashHex);
    const described = await describeCsv(csvPath);

    if (described.columns.length === 0) {
      await updateFileStatus(file.id, {
        status: "failed",
        error: "CSV has no parseable columns",
      });
      return;
    }

    const metadata: TabularMetadata = {
      kind: "csv",
      sheets: [
        {
          name: "Sheet1",
          columns: described.columns,
          rowCount: described.rowCount,
          sheetStorageKey: file.storageKey,
          sampleRows: described.sampleRows,
        },
      ],
    };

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
      { columns: described.columns.length, rowCount: described.rowCount },
      "tabular ingest completed",
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await updateFileStatus(file.id, { status: "failed", error: message });
    log.error({ err }, "tabular ingest failed");
    throw err;
  }
}
