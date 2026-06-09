/**
 * Generic bulk fan-out for the operator UI's bulk-action bars. A bulk action is
 * just the existing single-item command run once per id — so every item keeps
 * its own RBAC check and audit row, and we never invent a new "bulk" audit
 * vocabulary. `runBulk` bounds concurrency, dedupes ids, and never short-
 * circuits: a per-item rejection (including a thrown `AuthzError`) is collected
 * into `failed` so the caller can report partial success.
 *
 * Callers (bulk server actions in `src/app/actions/**`) should still do one
 * cheap `authz.require(...)` pre-check before `runBulk` to fail-fast on a fully
 * denied caller, then pass the SAME `AuthzContext` into every `perItem`.
 */

export type BulkResult = {
  succeeded: string[];
  failed: { id: string; error: string }[];
};

export async function runBulk(
  ids: string[],
  perItem: (id: string) => Promise<unknown>,
  opts: { concurrency?: number } = {},
): Promise<BulkResult> {
  const concurrency = Math.max(1, opts.concurrency ?? 5);
  const queue = [...new Set(ids)];
  const succeeded: string[] = [];
  const failed: { id: string; error: string }[] = [];
  let cursor = 0;

  async function worker(): Promise<void> {
    while (cursor < queue.length) {
      const id = queue[cursor++];
      if (id === undefined) break;
      try {
        await perItem(id);
        succeeded.push(id);
      } catch (err) {
        failed.push({ id, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, () => worker()));
  return { succeeded, failed };
}
