import { NextResponse } from "next/server";
import { Redis } from "ioredis";
import postgres from "postgres";
import { loadConfig } from "@/lib/config";

export const dynamic = "force-dynamic";

export async function GET() {
  const config = loadConfig();
  const checks: Record<string, "ok" | { error: string }> = {};

  // Postgres
  const sql = postgres(config.DATABASE_URL, { max: 1, idle_timeout: 1 });
  try {
    await sql`SELECT 1`;
    checks.postgres = "ok";
  } catch (err) {
    checks.postgres = { error: err instanceof Error ? err.message : String(err) };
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
    checks.redis = { error: err instanceof Error ? err.message : String(err) };
  } finally {
    redis.disconnect();
  }

  const allOk = Object.values(checks).every((v) => v === "ok");
  return NextResponse.json(
    { status: allOk ? "ok" : "degraded", checks },
    { status: allOk ? 200 : 503 },
  );
}
