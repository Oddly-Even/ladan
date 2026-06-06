import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { loadConfig } from "@/lib/config";
import * as schema from "./schema";

const config = loadConfig();

const queryClient = postgres(config.DATABASE_URL, {
  // One short-lived pool per process is fine for Phase 1 — Next.js route
  // handlers + the worker each get their own. Tune if we ever need to.
  max: 10,
  idle_timeout: 20,
  // Drop NOTICE-level messages on the floor — `TRUNCATE ... CASCADE` (used
  // heavily by test fixtures) emits one per cascaded table, swamping CI logs.
  // WARNING and EXCEPTION still propagate (the latter as a rejected query).
  onnotice: (notice) => {
    if (notice.severity !== "NOTICE" && notice.severity_local !== "NOTICE") {
      console.warn(notice);
    }
  },
});

export const db = drizzle({ client: queryClient, schema, casing: "snake_case" });

export type DB = typeof db;

// Drain the pool so short-lived processes (CLI) exit promptly instead of
// blocking the event loop until `idle_timeout`. Long-lived processes (Next.js,
// workers) never call this.
export const closeDb = (): Promise<void> => queryClient.end({ timeout: 5 });
