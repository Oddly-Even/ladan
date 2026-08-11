/**
 * Next.js instrumentation hook — runs once per server-process boot before
 * routes accept traffic. The single instrumentation entry point: registers the
 * OTel SDK, runs the OAuth boot check, and ensures the embedded-AS signing key.
 *
 * There must be exactly ONE instrumentation file. Next compiles either the root
 * `instrumentation.ts` OR `src/instrumentation.ts` — never both — so a second
 * file silently shadows this one and its register() never runs. (That shadowing
 * left the system endpoints unseeded in production until the duplicate root file
 * was removed.)
 *
 * Edge runtime is skipped via the `NEXT_RUNTIME` check — Postgres + jose + the
 * OAuth verifier only need to be sane on the Node.js side.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { register: registerOtel } = await import("./lib/otel/bootstrap");
  registerOtel();
  const { assertOAuthBootConfig } = await import("./lib/auth/oauth/boot");
  await assertOAuthBootConfig();
  const { logger } = await import("./lib/logger");
  // The management + grounding surfaces are code-registered system mounts
  // (src/lib/mcp/system-mounts.ts) — nothing to seed since migration 0163.
  // Embedded-AS signing key (ID-JAG token endpoint). Same best-effort posture;
  // no-ops unless the deployment has an ID-JAG issuer configured.
  const { ensureSigningKeyIfConfigured } = await import("./lib/auth/as/keys");
  await ensureSigningKeyIfConfigured().catch((err: unknown) => {
    logger.warn({ err }, "ensureSigningKeyIfConfigured failed at boot");
  });
}
