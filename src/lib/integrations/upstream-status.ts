/**
 * Upstream status — "does the destination still have what we provisioned?"
 *
 * This is a DIFFERENT axis from provision drift. Drift
 * (`grants/provision-fingerprint.ts`) is a pure function of the grant and
 * deliberately never reads the remote: it answers "have WE changed since the
 * last push". That leaves the opposite failure invisible — somebody detaches
 * Ladan's MCP server in Eneo, and the channel keeps reading "Sökbar" forever,
 * because nothing about the grant changed.
 *
 * So the two axes stay separate on purpose, and the operator surface shows
 * both: drift says a re-sync would change something, upstream status says the
 * destination no longer matches what we believe.
 *
 * Both outcomes have the same two legitimate remedies, which is why the surface
 * offers them side by side rather than picking one: the removal may have been a
 * mistake (re-sync reattaches) or deliberate (unpublish drops Ladan's record).
 */
import type { AuthzContext } from "@/lib/auth/authz-context";
import type { GrantTargetBinding } from "@/lib/grants/target-bindings";

/**
 * What a probe found. Ordered roughly by how much is missing, but the surface
 * treats them as distinct causes with distinct copy — "the space is gone" and
 * "the space is there but our tools were removed" need different fixes.
 */
export const UPSTREAM_STATES = [
  /** Everything we provisioned is still in place. */
  "ok",
  /** The destination itself is gone (space / model deleted). */
  "target_missing",
  /** The destination exists, but Ladan's MCP server / tool server is no longer attached. */
  "tools_detached",
  /** The destination exists, but the end-user surface (Eneo assistant) is gone. */
  "surface_missing",
  /**
   * The server is registered and the surface exists, but the vendor's own
   * switch that exposes servers on that surface is off (Eneo's "allow tools
   * in the personal assistant"). Not a provisioning fault: re-sync cannot fix
   * it — the remedy sits in the vendor's admin UI, and a later re-sync (or the
   * admin picking the server there) completes the wiring.
   */
  "surface_disabled",
  /**
   * Everything we provisioned is in place, but the server is ALSO attached
   * somewhere we did not put it (another space, or a copied server entry
   * pointing at the same runtime URL). Nothing is broken — re-sync fixes
   * nothing — but the recorded destination understates actual reach.
   */
  "extra_attachments",
  /** The connection refused our credential. Not a provisioning problem. */
  "unauthorized",
  /** The host did not answer. Says nothing about the provisioning. */
  "unreachable",
  /** Never probed, or the binding predates probing. */
  "unknown",
] as const;
export type UpstreamState = (typeof UPSTREAM_STATES)[number];

/** A probe result plus a short, already-resolved detail for the operator. */
export type UpstreamProbe = {
  state: UpstreamState;
  /**
   * Vendor-supplied specifics worth showing verbatim — an id we looked for and
   * did not find. Never a raw response body: those are untranslated, leak
   * internals, and become an opaque digest in production.
   */
  detail?: string | null;
  /**
   * Per-enablement wiring verdicts, when the adapter walked the reach list —
   * the caller persists them so each row's "Finns/Bortkopplad" stays current.
   */
  rowWiring?: { id: string; wired: boolean }[];
};

/**
 * `ok` and the two "we cannot tell" states are not provisioning faults.
 * `extra_attachments` is deliberately NOT one either: nothing we pushed is
 * missing, so re-sync is not a remedy — the operator either approves the reach
 * or removes the attachment at the destination.
 */
export function isProvisioningFault(state: UpstreamState): boolean {
  return state === "target_missing" || state === "tools_detached" || state === "surface_missing";
}

/** Whether a probe result means the operator has something to decide. */
export function needsAttention(state: UpstreamState): boolean {
  return isProvisioningFault(state) || state === "unauthorized" || state === "extra_attachments";
}

/**
 * One place the provisioned server was found beyond the recorded reach — a
 * candidate the caller reconciles into an `origin: discovered` enablement row.
 * The operator either adopts it (approval that survives re-sweeps) or removes
 * the attachment at the destination; Ladan never mutates a destination it
 * does not own.
 */
export type UpstreamExtraCandidate = {
  kind: "space" | "personal_chat" | "server_duplicate";
  /** The foreign space's id, the personal-chat policy scope, or the duplicated server entry's id. */
  targetRef: string;
  name: string | null;
};

/**
 * How far the last sweep could see, persisted on the binding — the connection
 * credential lists only spaces it can access, so a clean sweep is "nothing
 * found where we looked", never "nothing exists".
 */
export type UpstreamSweepStats = {
  /** Foreign spaces the sweep actually read. */
  sweptSpaces: number;
  /** True when the sweep hit its cap and later spaces went unchecked. */
  truncated: boolean;
};

/**
 * Fold discovered reach into a probe state. Fault states win — a missing
 * space is worse news than a surplus one — and `extra_attachments` outranks
 * only `ok`: it is real information, not an error.
 */
export function mergeDiscoveredIntoState(
  base: UpstreamState,
  discoveredCount: number,
): UpstreamState {
  if (base !== "ok") return base;
  return discoveredCount > 0 ? "extra_attachments" : base;
}

/**
 * The vendor hook. Given a recorded binding, answer whether the destination
 * still holds what we pushed. Implementations must classify their own errors
 * rather than throwing: an unreachable host is a legitimate answer here, not an
 * exception for the caller to guess at.
 */
export type ProbeProvisionedTarget = (
  authz: AuthzContext,
  binding: GrantTargetBinding,
) => Promise<UpstreamProbe>;

/**
 * The optional inverse sweep: where ELSE is the provisioned server attached?
 * Expensive (it enumerates destinations), so the caller runs it only on the
 * operator's explicit re-check — never on a page render. `recordedSpaceRefs`
 * is the reach already on the books (ladan + adopted rows) so the sweep flags
 * only genuinely unrecorded attachments. Returns `null` when the sweep could
 * not run (host down, credential refused): a failed sweep says nothing, and
 * the caller keeps the previously stored answer.
 */
export type ProbeExtraAttachments = (
  authz: AuthzContext,
  binding: GrantTargetBinding,
  recordedSpaceRefs: string[],
) => Promise<{ candidates: UpstreamExtraCandidate[]; stats: UpstreamSweepStats } | null>;
