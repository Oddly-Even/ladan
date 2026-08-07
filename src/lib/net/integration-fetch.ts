/**
 * Network-failure normalization for the outward integration HTTP clients
 * (OpenWebUI, Eneo). A bare `fetch()` that can't reach its target throws an
 * undici `TypeError: fetch failed` whose real cause (ECONNREFUSED, DNS, …) is
 * buried in `err.cause`. These helpers turn that into a named, reasoned error
 * so the operator sees *which* integration failed and *why* — in the inline
 * provisioning alert, toasts, logs, and the management-MCP tool output.
 *
 * Kept separate from `providers/provider-faults.ts` (which classifies embedding
 * provider faults and pulls in Redis/DB): this module has no side-effect imports
 * and is safe to use from the thin HTTP clients.
 */

export type IntegrationUnreachableReason =
  | "refused"
  | "dns"
  | "timeout"
  | "reset"
  | "tls"
  | "network";

/** Short English cause phrase baked into the thrown error's message. */
const REASON_TEXT: Record<IntegrationUnreachableReason, string> = {
  refused: "connection refused",
  dns: "host not found",
  timeout: "timed out",
  reset: "connection reset",
  tls: "TLS error",
  network: "network error",
};

/**
 * Classify a thrown fetch error as a network-level failure, or `null` if it is
 * something else (an HTTP-status error, a JSON parse error, a bug) that should
 * keep propagating untouched. Walks the `cause` chain because undici nests the
 * real syscall error one or two levels below the `TypeError: fetch failed`.
 */
export function fetchFailureReason(err: unknown): IntegrationUnreachableReason | null {
  let cur: unknown = err;
  for (let depth = 0; cur instanceof Error && depth < 6; depth++) {
    if (cur.name === "AbortError") return null; // explicit cancellation, not a fault
    if (cur.name === "TimeoutError") return "timeout";
    const code = (cur as NodeJS.ErrnoException).code;
    switch (code) {
      case "ECONNREFUSED":
        return "refused";
      case "ENOTFOUND":
      case "EAI_AGAIN":
        return "dns";
      case "ETIMEDOUT":
      case "UND_ERR_CONNECT_TIMEOUT":
      case "UND_ERR_HEADERS_TIMEOUT":
      case "UND_ERR_BODY_TIMEOUT":
        return "timeout";
      case "ECONNRESET":
      case "EPIPE":
        return "reset";
      default:
        if (
          typeof code === "string" &&
          (code.startsWith("ERR_TLS") ||
            code.startsWith("ERR_SSL") ||
            code.startsWith("CERT_") ||
            code.startsWith("DEPTH_ZERO") ||
            code === "UNABLE_TO_VERIFY_LEAF_SIGNATURE")
        ) {
          return "tls";
        }
    }
    cur = (cur as { cause?: unknown }).cause;
  }
  // No specific errno surfaced — treat undici's generic "fetch failed" TypeError
  // as a network failure so the message never leaks raw to the operator.
  if (err instanceof TypeError && /fetch failed/i.test(err.message)) return "network";
  return null;
}

/**
 * A provisioning target answered, but rejected our credential (401/403). The
 * distinction from `IntegrationUnreachableError` is what the operator has to
 * fix: an unreachable target is an address/network problem, an unauthorized one
 * is a stored key that is missing, expired, or lacks admin rights. Vendor
 * clients throw this instead of their own `*ApiError` for those two statuses so
 * every surface can classify the failure without knowing the vendor.
 */
export class IntegrationAuthError extends Error {
  readonly integration: string;
  readonly baseUrl: string;
  /** 401 or 403 — kept apart because Eneo/OpenWebUI use them differently. */
  readonly status: number;

  constructor(integration: string, baseUrl: string, status: number, options?: { cause?: unknown }) {
    super(`${integration} at ${baseUrl} rejected the stored credential (HTTP ${status})`, options);
    this.name = "IntegrationAuthError";
    this.integration = integration;
    this.baseUrl = baseUrl;
    this.status = status;
  }
}

/** Whether an HTTP status means "your credential was refused", not "bad request". */
export function isAuthStatus(status: number): boolean {
  return status === 401 || status === 403;
}

/**
 * A provisioning target (OpenWebUI / Eneo connection) could not be reached. Carries
 * structured fields so the UI can show a translated, integration-named message and
 * a "check the connection" link. `cause` keeps the original errno for logs.
 */
export class IntegrationUnreachableError extends Error {
  readonly integration: string;
  readonly baseUrl: string;
  readonly reason: IntegrationUnreachableReason;

  constructor(
    integration: string,
    baseUrl: string,
    reason: IntegrationUnreachableReason,
    options?: { cause?: unknown },
  ) {
    super(`${integration} at ${baseUrl} is unreachable (${REASON_TEXT[reason]})`, options);
    this.name = "IntegrationUnreachableError";
    this.integration = integration;
    this.baseUrl = baseUrl;
    this.reason = reason;
  }
}

/**
 * Wrap a thrown fetch error as an `IntegrationUnreachableError` when it is a
 * network-level failure, else return `null` (caller rethrows the original).
 */
export function asIntegrationUnreachable(
  integration: string,
  baseUrl: string,
  err: unknown,
): IntegrationUnreachableError | null {
  const reason = fetchFailureReason(err);
  return reason
    ? new IntegrationUnreachableError(integration, baseUrl, reason, { cause: err })
    : null;
}

/**
 * A list-load that failed against the integration. The two arms are the two
 * different fixes: `unreachable` means the address or the network is wrong,
 * `unauthorized` means the address is right but the stored credential was
 * refused — the operator has to go re-paste a key, not check a firewall.
 */
export type ProvisionLoadFailure =
  | { ok: false; kind: "unreachable"; reason: IntegrationUnreachableReason; baseUrl: string }
  | { ok: false; kind: "unauthorized"; status: number; baseUrl: string };

/** Result of a provisioning list-load: the items, or a structured failure. */
export type ProvisionLoad<T> = { ok: true; items: T[] } | ProvisionLoadFailure;

/**
 * Run an integration list-load, converting a classified target failure into a
 * structured `{ ok: false }` result so the reason survives the server-action
 * boundary (Next.js redacts thrown error messages in production). Any other
 * error propagates unchanged — an unclassified throw is a bug, and swallowing
 * it here would hide it from the server log.
 */
export async function loadIntegrationList<T>(load: () => Promise<T[]>): Promise<ProvisionLoad<T>> {
  try {
    return { ok: true, items: await load() };
  } catch (err) {
    if (err instanceof IntegrationUnreachableError) {
      return { ok: false, kind: "unreachable", reason: err.reason, baseUrl: err.baseUrl };
    }
    if (err instanceof IntegrationAuthError) {
      return { ok: false, kind: "unauthorized", status: err.status, baseUrl: err.baseUrl };
    }
    throw err;
  }
}
