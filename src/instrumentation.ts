/**
 * Next.js instrumentation hook — runs once per server-process boot before
 * routes accept traffic. Used for the OAuth boot check and seeding the
 * code-defined system template servers (management + grounding); the existing
 * OTel SDK has its own bootstrap path (`src/lib/otel.ts`) because it has
 * runtime-specific edge/node distinctions.
 *
 * Edge runtime is skipped via the `NEXT_RUNTIME` check — Postgres + jose
 * + the OAuth verifier only need to be sane on the Node.js side.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { assertOAuthBootConfig } = await import("./lib/auth/oauth/boot");
  await assertOAuthBootConfig();
  // Idempotent seed of the static, deployment-wide template servers. Best-effort
  // — a transient DB hiccup here must not stop the server booting.
  const { ensureSystemTemplateServers } = await import("./lib/mcp/provisioning");
  const { logger } = await import("./lib/logger");
  await ensureSystemTemplateServers().catch((err: unknown) => {
    logger.warn({ err }, "ensureSystemTemplateServers failed at boot");
  });
}
