/**
 * One-time migration to the universal-endpoint model (Access-first Stage 2.5).
 * Ensures a universal MCP endpoint per embedding model that has collections,
 * then retires the legacy per-collection knowledge / feeds / open-eplatform
 * template servers — re-pointing restricted api_key grants at the universal
 * endpoint(s) for the collections they covered. Idempotent.
 *
 * Run once per deployment after `bun run db:migrate`:
 *   bun run scripts/migrate-universal-endpoints.ts
 *
 * The migration logic lives in `src/lib/mcp/migrate-universal.ts` so it can be
 * unit-tested; this is a thin runnable wrapper.
 */
import { migrateToUniversalEndpoints } from "@/lib/mcp/migrate-universal";
import { logger } from "@/lib/logger";

migrateToUniversalEndpoints().then(
  () => process.exit(0),
  (err) => {
    logger.error({ err: err instanceof Error ? err.message : err }, "migration failed");
    process.exit(1);
  },
);
