/**
 * Convert an XLSX workbook's bytes into a CSV per sheet. Used at ingest
 * time only — once converted, every downstream concern (schema describe,
 * row queries) goes through DuckDB's `read_csv_auto` against the resulting
 * CSV blobs, so the runtime query path stays format-agnostic.
 *
 * Why a one-shot conversion at ingest instead of querying XLSX directly
 * via DuckDB's `excel` community extension: the extension ships separately,
 * needs network install on first use, and adds a runtime dependency we'd
 * have to manage per platform. Converting once at ingest keeps the query
 * path lean and predictable.
 *
 * Uses ExcelJS (MIT). The `csv.writeBuffer({ sheetName })` API handles
 * RFC 4180 quoting for us — newlines and commas inside cells survive.
 */
import ExcelJS from "exceljs";
import { assertZipWithinBounds } from "../zip-guard";

export type SheetCsv = {
  /** User-visible sheet name as it appears in Excel. */
  name: string;
  /** UTF-8 CSV bytes ready to write to S3. */
  csv: Buffer;
};

/**
 * Parse XLSX bytes and emit a CSV blob per sheet, preserving workbook order.
 * Skips fully-empty sheets (those produce zero-byte CSVs and would just
 * confuse the LLM later).
 */
export async function convertXlsxToCsvSheets(xlsxBytes: Buffer): Promise<SheetCsv[]> {
  // XLSX is a zip; refuse decompression bombs before ExcelJS inflates it.
  assertZipWithinBounds(xlsxBytes);
  const workbook = new ExcelJS.Workbook();
  // ExcelJS ships an older un-parameterized `Buffer` type that TS can't
  // reconcile with modern `Buffer<ArrayBufferLike>` — same runtime value,
  // type cast is purely to satisfy the outdated upstream signature.
  await workbook.xlsx.load(xlsxBytes as unknown as Parameters<typeof workbook.xlsx.load>[0]);

  const out: SheetCsv[] = [];
  for (const worksheet of workbook.worksheets) {
    // ExcelJS counts rows even when they contain only stylings; `rowCount`
    // includes the trailing empty rows that operators sometimes leave. We
    // skip a sheet only when its actual row range is empty.
    if (worksheet.actualRowCount === 0) continue;

    const csv = await workbook.csv.writeBuffer({ sheetName: worksheet.name });
    // ExcelJS returns its own Buffer-like; normalize to a Node Buffer.
    out.push({ name: worksheet.name, csv: Buffer.from(csv) });
  }
  return out;
}
