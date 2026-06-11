/**
 * The global PII safe list (`pii_safe_value`) — operator-vetted identifiers
 * the scan matches but that are not personal data worth flagging or masking
 * (a shared mailbox, a documentation example personnummer).
 *
 * Read side: `getPiiSafeSet()` loads the table into a membership set with a
 * short TTL cache, so the per-segment/per-document mask and scan calls on the
 * ingest hot paths don't each hit the database. The TTL (not a process-wide
 * invalidation bus) is the cross-process consistency story: mutations happen
 * in the web process, masking mostly in workers, and a ≤10 s stale window on
 * in-flight ingests is self-healing — the mutation also NULLs the
 * `pii_mask_config` stamp on every affected row and enqueues the pii-remask
 * pass, which reconverges anything written under the old set.
 *
 * Write side: `insertPiiSafeValue` / `deletePiiSafeValue` are the service
 * calls under the compliance commands (src/lib/commands/compliance.ts), and
 * `resyncDocumentsForSafeValue` is the sync step both mutations run: one bulk
 * UPDATE marking the affected documents stale via the GIN containment probe,
 * then the existing remask job recomputes masks AND pii counts for exactly
 * those rows. Works in both directions because `pii_matches` stores the raw
 * scan result including safe values.
 */
import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { piiSafeValue, sourceDocument } from "@/lib/db/schema";
import { enqueuePiiRemask } from "@/lib/queue/file-ingest-queue";
import { piiSafeKey, type PiiKind, type PiiSafeSet } from "./kinds";

const CACHE_TTL_MS = 10_000;

let cached: { at: number; promise: Promise<PiiSafeSet> } | null = null;

export async function getPiiSafeSet(): Promise<PiiSafeSet> {
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.promise;
  const entry = { at: Date.now(), promise: loadSafeSet() };
  cached = entry;
  try {
    return await entry.promise;
  } catch (err) {
    // Don't cache a failed load — the next caller retries.
    if (cached === entry) cached = null;
    throw err;
  }
}

/** Drop the cache so the next `getPiiSafeSet()` reads the table again. */
export function invalidatePiiSafeSetCache(): void {
  cached = null;
}

async function loadSafeSet(): Promise<PiiSafeSet> {
  const rows = await db
    .select({ kind: piiSafeValue.kind, value: piiSafeValue.value })
    .from(piiSafeValue);
  return new Set(rows.map((r) => piiSafeKey(r.kind, r.value)));
}

export type PiiSafeValueRow = {
  id: string;
  kind: PiiKind;
  value: string;
  comment: string | null;
  createdAt: Date;
};

export async function listPiiSafeValues(): Promise<PiiSafeValueRow[]> {
  return db
    .select({
      id: piiSafeValue.id,
      kind: piiSafeValue.kind,
      value: piiSafeValue.value,
      comment: piiSafeValue.comment,
      createdAt: piiSafeValue.createdAt,
    })
    .from(piiSafeValue)
    .orderBy(sql`${piiSafeValue.createdAt} DESC`);
}

/**
 * Upsert one safe value (`value` must already be canonical — the command
 * canonicalizes). Idempotent: re-adding an existing value updates its
 * comment, so an agent retry never errors on the unique constraint.
 */
export async function insertPiiSafeValue(input: {
  kind: PiiKind;
  value: string;
  comment: string | null;
}): Promise<{ id: string }> {
  const [row] = await db
    .insert(piiSafeValue)
    .values(input)
    .onConflictDoUpdate({
      target: [piiSafeValue.kind, piiSafeValue.value],
      set: { comment: input.comment },
    })
    .returning({ id: piiSafeValue.id });
  if (!row) throw new Error("pii_safe_value upsert returned no row");
  return row;
}

export async function deletePiiSafeValue(
  id: string,
): Promise<{ kind: PiiKind; value: string } | null> {
  const [row] = await db
    .delete(piiSafeValue)
    .where(eq(piiSafeValue.id, id))
    .returning({ kind: piiSafeValue.kind, value: piiSafeValue.value });
  return row ?? null;
}

/**
 * The sync step after a safe-list mutation (either direction): find every
 * document whose raw scan matched the value (GIN `@>` probe on
 * `pii_matches`), mark them stale by NULLing the mask-config stamp, and
 * enqueue the pii-remask pass. The pass recomputes `masked_text` under the
 * new safe set AND refreshes `pii_counts`, rebuilding chunks/embeddings where
 * the mask actually changed. Returns how many documents are affected so the
 * operator UI can say so.
 */
export async function resyncDocumentsForSafeValue(
  kind: PiiKind,
  value: string,
): Promise<{ affectedDocuments: number }> {
  invalidatePiiSafeSetCache();
  const probe = JSON.stringify({ [kind]: [value] });
  const rows = await db
    .update(sourceDocument)
    .set({ piiMaskConfig: null })
    .where(sql`${sourceDocument.piiMatches} @> ${probe}::jsonb`)
    .returning({ id: sourceDocument.id });
  if (rows.length > 0) await enqueuePiiRemask();
  return { affectedDocuments: rows.length };
}
