/**
 * Next.js instrumentation hook — runs once per server-process boot before
 * routes accept traffic. Used here exclusively for the OAuth boot check;
 * the existing OTel SDK has its own bootstrap path (`src/lib/otel.ts`)
 * because it has runtime-specific edge/node distinctions.
 *
 * Edge runtime is skipped via the `NEXT_RUNTIME` check — Postgres + jose
 * + the OAuth verifier only need to be sane on the Node.js side.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { assertOAuthBootConfig } = await import("./lib/auth/oauth/boot");
  await assertOAuthBootConfig();
}
