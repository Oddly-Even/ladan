/**
 * Boot-time sanity check for the OAuth resource-server config. Runs once
 * at startup (from `src/instrumentation.ts`). Refuses to start the
 * process when any `mcp_server` row is `auth_mode='oauth'` but the
 * deployment has no `OAUTH_ISSUER` configured — that combination would
 * mean every oauth-mode call returns `discovery_failed`, which is loud
 * at runtime but silent at deploy time. We want loud at deploy time.
 *
 * Static-bearer servers are unaffected: if no oauth rows exist, this is
 * a no-op even when `OAUTH_ISSUER` is unset.
 */
import postgres from "postgres";
import { logger } from "@/lib/logger";

export async function assertOAuthBootConfig(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) return; // db not configured here — leave the DB-level error to surface elsewhere

  const issuerSet = (process.env.OAUTH_ISSUER ?? "").length > 0;
  // No oauth rows means no constraint — skip the lookup entirely if the
  // env is set OR the table is empty.
  if (issuerSet) {
    logger.info(
      {
        issuer: process.env.OAUTH_ISSUER,
        defaultScopes: process.env.OAUTH_DEFAULT_SCOPES ?? "",
      },
      "oauth boot config: issuer configured",
    );
    return;
  }

  // Cheap one-off query; we don't need to keep the pool open.
  const client = postgres(databaseUrl, { max: 1, idle_timeout: 1 });
  try {
    const rows = await client<{ count: string }[]>`
      SELECT COUNT(*)::text AS count
      FROM mcp_server
      WHERE auth_mode = 'oauth'
    `;
    const count = Number(rows[0]?.count ?? "0");
    if (count > 0) {
      logger.fatal(
        { oauthServerCount: count },
        "OAUTH_ISSUER is unset but oauth-mode MCP servers exist — refusing to start",
      );
      // Explicit non-zero exit so process orchestrators (docker, k8s)
      // restart-loop until the operator fixes the config.
      process.exit(78); // EX_CONFIG
    }
  } catch (err) {
    // Don't block boot on a transient DB hiccup — the runtime will
    // surface OAuth issues clearly when traffic hits.
    logger.warn({ err }, "oauth boot check: db query failed (skipping)");
  } finally {
    await client.end({ timeout: 1 });
  }
}
