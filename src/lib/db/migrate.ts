/**
 * Run drizzle-kit migrations against the configured DATABASE_URL.
 * Invoked via `bun run db:migrate`.
 *
 * Why not just `drizzle-kit migrate`? Because we also want the
 * `CREATE EXTENSION vector` to run before any migration that uses
 * `vector(N)` — keeping it here means we don't need to special-case
 * the order in drizzle-kit's flow.
 */
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { sql } from "drizzle-orm";
import postgres from "postgres";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}

const client = postgres(databaseUrl, {
  max: 1,
  // `CREATE EXTENSION IF NOT EXISTS` and similar emit NOTICEs on every run;
  // they're noise in CI logs. Keep WARNING and above.
  onnotice: (notice) => {
    if (notice.severity !== "NOTICE" && notice.severity_local !== "NOTICE") {
      console.warn(notice);
    }
  },
});
const db = drizzle({ client });

try {
  // Required by the per-dim chunk_embedding tables (created lazily at runtime).
  // pgcrypto provides gen_random_uuid() for default UUID PKs.
  await db.execute(sql`CREATE EXTENSION IF NOT EXISTS pgcrypto`);
  await db.execute(sql`CREATE EXTENSION IF NOT EXISTS vector`);

  await migrate(db, { migrationsFolder: "./drizzle/migrations" });

  console.log("migrations: ok");
} catch (err) {
  console.error("migrations: failed", err);
  process.exit(1);
} finally {
  await client.end({ timeout: 1 });
}
