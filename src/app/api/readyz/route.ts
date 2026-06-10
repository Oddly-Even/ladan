import { NextResponse } from "next/server";
import { Redis } from "ioredis";
import postgres from "postgres";
import { loadConfig } from "@/lib/config";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

/**
 * Unauthenticated readiness probe — per-check booleans only. The underlying
 * error (which can carry internal hostnames or connection-string fragments)
 * goes to the server log, never the response body.
 */
export async function GET() {
  const config = loadConfig();
  const checks: Record<string, "ok" | "failed"> = {};

  // Postgres
  const sql = postgres(config.DATABASE_URL, { max: 1, idle_timeout: 1 });
  try {
    await sql`SELECT 1`;
    checks.postgres = "ok";
  } catch (err) {
    logger.warn({ err }, "readyz: postgres check failed");
    checks.postgres = "failed";
  } finally {
    await sql.end({ timeout: 1 });
  }

  // Redis
  const redis = new Redis(config.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1 });
  try {
    await redis.connect();
    await redis.ping();
    checks.redis = "ok";
  } catch (err) {
    logger.warn({ err }, "readyz: redis check failed");
    checks.redis = "failed";
  } finally {
    redis.disconnect();
  }

  const allOk = Object.values(checks).every((v) => v === "ok");
  return NextResponse.json(
    { status: allOk ? "ok" : "degraded", checks },
    { status: allOk ? 200 : 503 },
  );
}
