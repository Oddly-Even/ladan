/**
 * Next.js automatically loads this file on server start (App Router).
 * https://nextjs.org/docs/app/building-your-application/optimizing/open-telemetry
 *
 * We only register on the `nodejs` runtime — the edge runtime doesn't
 * support the Node SDK, and we don't run any code there anyway.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { register: registerOtel } = await import("./src/lib/otel/bootstrap");
  registerOtel();
}
