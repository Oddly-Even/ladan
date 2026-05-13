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
});

export const db = drizzle({ client: queryClient, schema, casing: "snake_case" });

export type DB = typeof db;
