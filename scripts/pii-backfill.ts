/**
 * Backfill `source_document.pii_counts` / `pii_matches` for rows written
 * before the ingest PII scan existed. Idempotent, restartable (rows with
 * `pii_matches IS NULL` are the work list). Pure local regex + checksum
 * validation — no provider calls.
 *
 * The same pass runs as the `pii-backfill` job on the file-ingest worker,
 * triggered from the dashboard's "Personal-data scan" panel or the management
 * MCP op `backfill_pii`; this script runs it inline from a shell.
 *
 *   docker exec ladan-dev bash -lc "cd /workspace && bun run pii:backfill"
 */
import { backfillPiiCounts } from "@/lib/pii/backfill";

try {
  const result = await backfillPiiCounts({
    onBatch: (p) => console.log(`pii-backfill: ${p.scanned} scanned, ${p.flagged} flagged…`),
  });
  console.log(
    `pii-backfill: done — ${result.scanned} document(s) scanned, ${result.flagged} containing personal data.`,
  );
  process.exit(0);
} catch (err) {
  console.error("pii-backfill: failed", err);
  process.exit(1);
}
