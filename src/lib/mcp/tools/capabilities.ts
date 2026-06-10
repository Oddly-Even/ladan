/**
 * Cross-cutting tool-kind capability policy — one place that classifies tool
 * KINDS by what they imply about the server exposing them. The upload gate
 * (`src/lib/files/mcp-upload.ts`), the playground session bar, and the operator
 * "accepts file uploads" badge all derive from this, instead of hard-coding a
 * set of template ids that can drift from the actual tool surface.
 *
 * Pure constants only — safe to import from both client components and the
 * `lib/files` upload path.
 */

/**
 * Kinds that INTAKE file bytes. Their presence on a server is the definition of
 * "this server accepts file uploads" — it drives the `POST /api/mcp/{slug}/files`
 * gate and the operator badge. qa / summarize / list_files / delete_file /
 * inspect_table / query_table / transcribe only *consume* already-ingested
 * files, so they are deliberately NOT intake kinds.
 */
export const FILE_INTAKE_TOOL_KINDS: ReadonlySet<string> = new Set(["ingest_url"]);

export function isFileIntakeToolKind(kind: string): boolean {
  return FILE_INTAKE_TOOL_KINDS.has(kind);
}

/**
 * Tool kinds whose handlers consume `ctx.sessionId`. The playground surfaces a
 * shared Mcp-Session-Id bar when any tool on the server is in this set, so all
 * dialogs run under the same session by default.
 */
export const SESSION_SCOPED_TOOL_KINDS: ReadonlySet<string> = new Set([
  "ingest_url",
  "list_files",
  "delete_file",
  "file_workbench_qa",
  "file_workbench_summarize",
  "file_workbench_transcribe",
  "file_workbench_transcription_status",
  "file_workbench_audio_metadata",
  "file_workbench_inspect_table",
  "file_workbench_query_table",
  "file_workbench_assert_table",
]);

export function isSessionScopedToolKind(kind: string): boolean {
  return SESSION_SCOPED_TOOL_KINDS.has(kind);
}

/**
 * Capability bundles — the unit at which an `api_key` grants access to a
 * server's tools. A bundle is all-or-nothing: granting `file_workbench` grants
 * the whole intake→qa→summarize→… cluster (you can't get `qa` without `ingest`),
 * and granting `knowledge` grants search + the browse/get/recent-changes read
 * tools together. `ingest` is the durable "add files to the collection" surface
 * (the `ingest_documents` tool) — distinct from `file_workbench`, whose intake is
 * ephemeral/session-scoped. This is what lets Eneo express "this assistant gets
 * exactly these tools" as a small fixed set of toggles rather than per-tool wiring.
 *
 * Kinds NOT mapped to a bundle are **always-on / not capability-gated**:
 *   - `grounding` — free context, granted unconditionally.
 *   - `ask_user` / `apps_demo_greeting` — content-free UI affordances.
 * So when a key carries a capability scope, an un-bundled kind passes the filter
 * unchanged; only bundled kinds are gated.
 *
 * The privileged control-plane surfaces (`management_op` / `openwebui_op`) are
 * **explicit-only** capabilities: a grant reaches them only when its capability
 * scope literally lists `management` / `openwebui_admin`. The all-permissive
 * `null` scope covers every implicit (retrieval) bundle but never these — so an
 * unscoped grant can search knowledge everywhere yet never administer the
 * deployment. Endpoints carry no per-grant access of their own, so this is THE
 * gate in front of the control plane.
 */
// Order is presentation-canonical: the grant wizard's picker and the
// effective-tools grouping both render in this order. A dependent bundle
// (CAPABILITY_REQUIRES) sits directly after its prerequisites so the
// relationship reads top-to-bottom — introspection right under the four
// retrieval bundles it requires.
export const CAPABILITIES = [
  "knowledge",
  "deep_retrieve",
  "overview",
  "deep_research",
  "introspection",
  "file_workbench",
  "audio",
  "ingest",
  "feeds",
  "eservices",
  "management",
  "openwebui_admin",
] as const;
export type Capability = (typeof CAPABILITIES)[number];

const CAPABILITY_SET: ReadonlySet<string> = new Set(CAPABILITIES);

/**
 * Capabilities a `null` (all-permissive) scope does NOT confer — they must be
 * literally present in the grant's capability array. Privileged control planes.
 */
export const EXPLICIT_ONLY_CAPABILITIES: ReadonlySet<Capability> = new Set([
  "management",
  "openwebui_admin",
]);

export function isExplicitOnlyCapability(value: Capability): boolean {
  return EXPLICIT_ONLY_CAPABILITIES.has(value);
}

/** The retrieval bundles a `null` (all-permissive) scope covers — everything but the explicit-only control planes. */
export const IMPLICIT_CAPABILITIES: readonly Capability[] = CAPABILITIES.filter(
  (c) => !EXPLICIT_ONLY_CAPABILITIES.has(c),
);

export function isCapability(value: string): value is Capability {
  return CAPABILITY_SET.has(value);
}

/** Non-file-workbench kind → bundle. The file cluster is `SESSION_SCOPED_TOOL_KINDS`. */
const CAPABILITY_BY_TOOL_KIND: Readonly<Record<string, Capability>> = {
  search_knowledge: "knowledge",
  browse_documents: "knowledge",
  get_document: "knowledge",
  expand_context: "knowledge",
  list_recent_changes: "knowledge",
  // Meta-tools that explain the system itself (provenance, price tags) rather
  // than retrieve content. Their own bundle so a grant opts in explicitly —
  // a "Kunskap"-scoped integration doesn't silently grow them.
  get_lineage: "introspection",
  estimate_cost: "introspection",
  // Durable, collection-scoped file ingest (≠ the ephemeral file_workbench).
  ingest_collection_file: "ingest",
  deep_retrieve: "deep_retrieve",
  overview: "overview",
  deep_research: "deep_research",
  search_feeds: "feeds",
  search_eservices: "eservices",
  management_op: "management",
  openwebui_op: "openwebui_admin",
};

/**
 * The audio pair splits out of `file_workbench` into its own standalone
 * bundle: transcribe starts a per-minute billed provider call, so granting
 * "files" must not silently grant metered speech-to-text.
 */
const AUDIO_TOOL_KINDS: ReadonlySet<string> = new Set([
  "file_workbench_transcribe",
  "file_workbench_transcription_status",
  "file_workbench_audio_metadata",
]);

/**
 * Session-file plumbing BOTH `file_workbench` and `audio` carry: either bundle
 * needs a way to get files into the session and manage them, so these kinds
 * are members of both (ANY-OF at gate time). The tool materializes once per
 * server — a grant holding both bundles sees one ingest tool, not two.
 */
const SHARED_FILE_PLUMBING_KINDS: ReadonlySet<string> = new Set([
  "ingest_url",
  "list_files",
  "delete_file",
]);

/**
 * Every capability bundle a tool kind belongs to (a kind can sit in more than
 * one — the session-file plumbing above). Empty array ⇒ always-on /
 * not-capability-gated (grounding, ask_user), exempt from capability-scope
 * filtering. The FIRST entry is the kind's primary bundle, used for display
 * grouping.
 */
export function capabilitiesForToolKind(kind: string): readonly Capability[] {
  if (SHARED_FILE_PLUMBING_KINDS.has(kind)) return ["file_workbench", "audio"];
  if (AUDIO_TOOL_KINDS.has(kind)) return ["audio"];
  if (SESSION_SCOPED_TOOL_KINDS.has(kind)) return ["file_workbench"];
  const single = CAPABILITY_BY_TOOL_KIND[kind];
  return single ? [single] : [];
}

/**
 * The kind's primary capability bundle (for display grouping), or `null` for
 * an always-on / not-capability-gated kind. Gating uses the full
 * `capabilitiesForToolKind` membership, not this.
 */
export function capabilityForToolKind(kind: string): Capability | null {
  return capabilitiesForToolKind(kind)[0] ?? null;
}

/**
 * Capability dependency graph — ANY-OF semantics, like recipes' `requiresTools`:
 * a dependent bundle is only meaningful when at least one of its prerequisites
 * is also granted. `introspection`'s meta-tools trace and price retrieval, so a
 * grant with no retrieval bundle would get tools that can never do useful work.
 *
 * One graph, three consumers (keep them in sync by construction, not by hand):
 *   - write-time validation (`CapabilitiesField` superRefine in
 *     `src/lib/commands/api-keys.ts`) rejects unsatisfied sets,
 *   - the grant wizard disables dependents until a prerequisite is checked
 *     (`scope-fields.tsx`),
 *   - `toolKindAllowedByCapabilities` AND-gates at request time as the backstop
 *     for rows that predate the rule.
 */
export const CAPABILITY_REQUIRES: Partial<Record<Capability, readonly Capability[]>> = {
  introspection: ["knowledge", "deep_retrieve", "overview", "deep_research"],
};

export type CapabilityDependencyViolation = {
  capability: Capability;
  requiresAnyOf: readonly Capability[];
};

/**
 * The dependency violations in a capability set: every selected bundle whose
 * `CAPABILITY_REQUIRES` entry is satisfied by none of the other selections.
 * Empty array ⇒ the set is valid.
 */
export function unsatisfiedCapabilityDependencies(
  caps: readonly Capability[],
): CapabilityDependencyViolation[] {
  const selected = new Set(caps);
  const violations: CapabilityDependencyViolation[] = [];
  for (const cap of selected) {
    const requiresAnyOf = CAPABILITY_REQUIRES[cap];
    if (requiresAnyOf && !requiresAnyOf.some((r) => selected.has(r))) {
      violations.push({ capability: cap, requiresAnyOf });
    }
  }
  return violations;
}

/**
 * Drop dependents whose prerequisites are absent, to fixpoint (a removed
 * dependent may itself have been another bundle's prerequisite). Order is
 * preserved. Used by the wizard's toggle handler so unchecking the last
 * prerequisite auto-unchecks the dependent instead of leaving a dangling check.
 */
export function pruneUnsatisfiedCapabilities(caps: readonly Capability[]): Capability[] {
  let current = [...caps];
  for (;;) {
    const invalid = new Set(unsatisfiedCapabilityDependencies(current).map((v) => v.capability));
    if (invalid.size === 0) return current;
    current = current.filter((c) => !invalid.has(c));
  }
}

/**
 * Whether a key whose capability ceiling is `allowed` may expose a tool of this
 * kind — satisfied by ANY of the kind's bundles. `allowed === null` ⇒ every
 * implicit bundle (legacy/unscoped key) — but NEVER an explicit-only
 * capability, which requires literal membership. Un-bundled kinds (empty
 * membership) are always allowed. A bundle with an unsatisfied
 * `CAPABILITY_REQUIRES` entry is blocked even when granted — the backstop for
 * sets that predate the dependency rule (write-time validation rejects them
 * now). A null ceiling satisfies every dependency by construction (it covers
 * all implicit bundles).
 */
export function toolKindAllowedByCapabilities(
  kind: string,
  allowed: readonly Capability[] | null,
): boolean {
  const caps = capabilitiesForToolKind(kind);
  if (caps.length === 0) return true;
  return caps.some((cap) => {
    if (allowed === null) return !EXPLICIT_ONLY_CAPABILITIES.has(cap);
    if (!allowed.includes(cap)) return false;
    const requiresAnyOf = CAPABILITY_REQUIRES[cap];
    return !requiresAnyOf || requiresAnyOf.some((r) => allowed.includes(r));
  });
}

/**
 * Whether a key whose capability ceiling is `allowed` reaches ANY tool of the
 * given kinds — i.e. whether the grant is usable at all on an endpoint with
 * this tool surface. The endpoint detail page lists only grants that pass this:
 * a key without `management` authenticates on the management endpoint but its
 * tool list clamps to zero, so showing it as "using this endpoint" would be
 * misleading.
 */
export function anyToolKindAllowedByCapabilities(
  kinds: readonly string[],
  allowed: readonly Capability[] | null,
): boolean {
  return kinds.some((kind) => toolKindAllowedByCapabilities(kind, allowed));
}
