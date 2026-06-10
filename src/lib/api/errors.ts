/**
 * Error-body hygiene for bearer-facing REST routes. A caught `err.message`
 * passed straight to the response can carry driver internals — Postgres
 * constraint names, schema identifiers, connection details — which is more
 * than an external integration should learn from a 4xx/5xx. Plain `Error`s
 * thrown by our own route/service code (deliberate, operator-readable
 * messages) pass through; anything subclassed (PostgresError, TypeError,
 * zod internals, driver errors) collapses to a generic message — the full
 * error belongs in the server log, not the body.
 */
export function publicErrorMessage(err: unknown, fallback = "internal error"): string {
  if (err instanceof Error && err.constructor === Error) return err.message;
  return fallback;
}
