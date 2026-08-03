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
  // Enterprise-managed auth (ID-JAG) accepts either its own issuer var or
  // the shared OAUTH_ISSUER fallback.
  const idJagIssuerSet = issuerSet || (process.env.IDJAG_TRUSTED_ISSUER ?? "").length > 0;
  // No oauth/enterprise rows means no constraint — skip the lookup entirely
  // when both issuer requirements are already satisfiable.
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
    const rows = await client<{ mode: string; count: string }[]>`
      SELECT auth_mode AS mode, COUNT(*)::text AS count
      FROM mcp_server
      WHERE auth_mode IN ('oauth', 'enterprise_oauth')
      GROUP BY auth_mode
    `;
    const oauthCount = Number(rows.find((r) => r.mode === "oauth")?.count ?? "0");
    const enterpriseCount = Number(rows.find((r) => r.mode === "enterprise_oauth")?.count ?? "0");
    if (oauthCount > 0) {
      logger.fatal(
        { oauthServerCount: oauthCount },
        "OAUTH_ISSUER is unset but oauth-mode MCP servers exist — refusing to start",
      );
      // Explicit non-zero exit so process orchestrators (docker, k8s)
      // restart-loop until the operator fixes the config.
      process.exit(78); // EX_CONFIG
    }
    if (enterpriseCount > 0 && !idJagIssuerSet) {
      logger.fatal(
        { enterpriseOauthServerCount: enterpriseCount },
        "Neither IDJAG_TRUSTED_ISSUER nor OAUTH_ISSUER is set but enterprise_oauth-mode MCP servers exist — refusing to start",
      );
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
