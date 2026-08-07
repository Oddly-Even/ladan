/**
 * One shape for "is this integration connection actually usable right now?".
 *
 * Every surface that shows connection health — the integration hub cards, the
 * connection dialogs' save-time validation, the service builder's destination
 * step — renders the same three failure reasons, so they classify once here
 * instead of each re-deriving "was that a 401 or a refused socket?" from a
 * vendor error. Classification is possible without vendor knowledge because the
 * thin HTTP clients already throw the two named errors from
 * `@/lib/net/integration-fetch`.
 *
 * `detail` is the raw English error text. It is for logs and the management-MCP
 * surface; operator UI renders the translated `reason` copy instead, never this.
 */
import { IntegrationAuthError, IntegrationUnreachableError } from "@/lib/net/integration-fetch";

/**
 * Why a probe failed, in the order the operator should think about it:
 * `unauthorized` — the instance answered and refused the credential (re-paste the key);
 * `unreachable` — nothing answered at that address (fix the URL or the network);
 * `error` — it answered something we could not use (wrong path, 5xx, non-JSON).
 */
export type ConnectionProbeReason = "unauthorized" | "unreachable" | "error";

export type ConnectionProbe =
  | {
      ok: true;
      /**
       * How many publish destinations the credential can see (Eneo spaces,
       * OpenWebUI models) when the probe enumerated them. Omitted by probes that
       * read a config surface instead — a working credential is the signal there.
       */
      destinations?: number;
    }
  | { ok: false; reason: ConnectionProbeReason; detail: string };

/**
 * Run one authenticated read against an integration and classify the outcome.
 * Never throws: the caller always gets a result it can render or store.
 */
export async function probeConnection(
  read: () => Promise<{ destinations?: number }>,
): Promise<ConnectionProbe> {
  try {
    const { destinations } = await read();
    return destinations === undefined ? { ok: true } : { ok: true, destinations };
  } catch (err) {
    if (err instanceof IntegrationAuthError) {
      return { ok: false, reason: "unauthorized", detail: err.message };
    }
    if (err instanceof IntegrationUnreachableError) {
      return { ok: false, reason: "unreachable", detail: err.message };
    }
    return { ok: false, reason: "error", detail: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * A failed probe raised as an error — for the commands that refuse to persist a
 * credential the target rejected. Carries the classified `reason` so the web
 * adapter can translate it (`Errors.integrations.*`) while the management-MCP
 * surface keeps the stable English `message`.
 */
export class ConnectionProbeError extends Error {
  readonly integration: string;
  readonly baseUrl: string;
  readonly reason: ConnectionProbeReason;

  constructor(integration: string, baseUrl: string, reason: ConnectionProbeReason, detail: string) {
    super(`${integration} at ${baseUrl} did not accept the credential (${reason}): ${detail}`);
    this.name = "ConnectionProbeError";
    this.integration = integration;
    this.baseUrl = baseUrl;
    this.reason = reason;
  }
}
