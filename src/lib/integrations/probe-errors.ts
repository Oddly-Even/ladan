/**
 * The one place a thrown integration error becomes an `UpstreamState`.
 *
 * Shared by both vendor probes so "the host is down" and "the key was refused"
 * classify identically whichever integration reported them — the operator's fix
 * is the same in both cases, and it is not a provisioning fix.
 */
import { IntegrationAuthError, IntegrationUnreachableError } from "@/lib/net/integration-fetch";
import type { UpstreamProbe } from "./upstream-status";

/** Whether a thrown vendor error means "no such thing" rather than "no answer". */
export function isNotFound(err: unknown): boolean {
  const status = (err as { status?: unknown } | null)?.status;
  return status === 404;
}

/**
 * Map a connection-level throw to a probe result. Returns null when the error
 * is not a connection failure, so the caller can decide what it meant.
 */
export function connectionFailureProbe(err: unknown): UpstreamProbe | null {
  if (err instanceof IntegrationAuthError) {
    return { state: "unauthorized", detail: null };
  }
  if (err instanceof IntegrationUnreachableError) {
    return { state: "unreachable", detail: null };
  }
  return null;
}

/**
 * Run a probe body, folding connection failures into states. Anything else is
 * genuinely unexpected and surfaces as `unreachable` rather than crashing the
 * page the probe renders into — a broken probe must never take the service page
 * with it.
 */
export async function guardProbe(run: () => Promise<UpstreamProbe>): Promise<UpstreamProbe> {
  try {
    return await run();
  } catch (err) {
    return connectionFailureProbe(err) ?? { state: "unreachable", detail: null };
  }
}
