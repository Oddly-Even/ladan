/**
 * Reset the deployment to a "new user" state: wipe ALL content and serving
 * state, keeping only what a fresh operator would still expect to be
 * configured — operator accounts, model providers + registered models, and
 * the instance settings.
 *
 *   docker exec ladan-dev bash -lc "cd /workspace && bun run db:reset-content -- --yes"
 *
 * What survives: `user`, `provider_credential`, `embedding_model`,
 * `completion_model`, `rerank_model`, `transcription_model`,
 * `instance_settings` (operator sessions are cookie-based, so you stay
 * logged in). Everything else in the public schema is truncated, the
 * per-collection `ce_*` derived tables are dropped, and the Redis database
 * is flushed (queued jobs + auth caches would otherwise reference deleted
 * rows). Objects in MinIO/S3 are NOT deleted — orphaned upload bytes linger
 * until the bucket is cleared manually.
 *
 * Destructive and dev-only: requires the explicit `--yes` flag and refuses
 * to run in production.
 */
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { redisConnection } from "@/lib/queue/connection";

const KEEP = new Set([
  "user",
  "provider_credential",
  "embedding_model",
  "completion_model",
  "rerank_model",
  "transcription_model",
  "instance_settings",
]);

if (process.env.NODE_ENV === "production") {
  console.error("reset-content: refusing to run in production.");
  process.exit(1);
}
if (!process.argv.includes("--yes")) {
  console.error(
    "reset-content: this wipes ALL content (collections, sources, documents, grants, " +
      "endpoints, usage, audit) and keeps only users + model providers + instance settings.\n" +
      "Re-run with --yes to confirm.",
  );
  process.exit(1);
}

try {
  const tables = await db.execute<{ table_name: string }>(sql`
    SELECT table_name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
  `);
  const names = tables.map((t) => t.table_name);
  const derived = names.filter((n) => n.startsWith("ce_"));
  const wipe = names.filter((n) => !KEEP.has(n) && !n.startsWith("ce_"));

  // Per-collection derived tables are dropped, not truncated — their
  // collections are about to disappear, and reconcile recreates them on demand.
  for (const name of derived) {
    await db.execute(sql.raw(`DROP TABLE IF EXISTS "${name}"`));
  }
  if (wipe.length > 0) {
    await db.execute(
      sql.raw(`TRUNCATE ${wipe.map((n) => `"${n}"`).join(", ")} RESTART IDENTITY CASCADE`),
    );
  }

  // Queued jobs and the api-key auth cache reference rows that no longer exist.
  const redis = redisConnection();
  await redis.flushdb();
  await redis.quit();

  console.log(
    `reset-content: truncated ${wipe.length} table(s), dropped ${derived.length} ce_* table(s), ` +
      `flushed Redis. Kept: ${[...KEEP].join(", ")}.`,
  );
  console.log("reset-content: note — MinIO/S3 objects are not deleted (orphaned bytes remain).");
  process.exit(0);
} catch (err) {
  console.error("reset-content: failed", err);
  process.exit(1);
}
