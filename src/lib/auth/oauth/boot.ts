/**
 * Boot-time sanity check for the enterprise-managed-authorization config.
 * Runs once at startup (from `src/instrumentation.ts`). Refuses to start
 * the process when any `service_channel` is `credential_mode =
 * 'enterprise_oauth'` but neither IDJAG_TRUSTED_ISSUER nor OAUTH_ISSUER is
 * configured — that combination would mean every SSO call fails, which is
 * loud at runtime but silent at deploy time. We want loud at deploy time.
 *
 * Static-bearer channels are unaffected: with no SSO channels this is a
 * no-op even when both issuer vars are unset.
 */
import postgres from "postgres";
import { logger } from "@/lib/logger";

export async function assertOAuthBootConfig(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) return; // db not configured here — leave the DB-level error to surface elsewhere

  // Enterprise-managed auth (ID-JAG) accepts either its own issuer var or
  // the shared OAUTH_ISSUER fallback.
  const idJagIssuerSet =
    (process.env.OAUTH_ISSUER ?? "").length > 0 ||
    (process.env.IDJAG_TRUSTED_ISSUER ?? "").length > 0;
  if (idJagIssuerSet) {
    logger.info(
      {
        issuer: process.env.IDJAG_TRUSTED_ISSUER ?? process.env.OAUTH_ISSUER,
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
      FROM service_channel
      WHERE credential_mode = 'enterprise_oauth'
    `;
    const enterpriseCount = Number(rows[0]?.count ?? "0");
    if (enterpriseCount > 0) {
      logger.fatal(
        { enterpriseChannelCount: enterpriseCount },
        "Neither IDJAG_TRUSTED_ISSUER nor OAUTH_ISSUER is set but enterprise_oauth channels exist — refusing to start",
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
