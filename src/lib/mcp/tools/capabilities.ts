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
export const FILE_INTAKE_TOOL_KINDS: ReadonlySet<string> = new Set(["file_workbench_ingest_url"]);

export function isFileIntakeToolKind(kind: string): boolean {
  return FILE_INTAKE_TOOL_KINDS.has(kind);
}

/**
 * Tool kinds whose handlers consume `ctx.sessionId`. The playground surfaces a
 * shared Mcp-Session-Id bar when any tool on the server is in this set, so all
 * dialogs run under the same session by default.
 */
export const SESSION_SCOPED_TOOL_KINDS: ReadonlySet<string> = new Set([
  "file_workbench_ingest_url",
  "file_workbench_list_files",
  "file_workbench_delete_file",
  "file_workbench_qa",
  "file_workbench_summarize",
  "file_workbench_transcribe",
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
export const CAPABILITIES = [
  "knowledge",
  "deep_retrieve",
  "overview",
  "deep_research",
  "file_workbench",
  "ingest",
  "feeds",
  "eservices",
  "introspection",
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
 * The capability bundle a tool kind belongs to, or `null` for an always-on /
 * not-capability-gated kind (grounding, ask_user). A `null` result means the
 * kind is exempt from capability-scope filtering.
 */
export function capabilityForToolKind(kind: string): Capability | null {
  if (SESSION_SCOPED_TOOL_KINDS.has(kind)) return "file_workbench";
  return CAPABILITY_BY_TOOL_KIND[kind] ?? null;
}

/**
 * Whether a key whose capability ceiling is `allowed` may expose a tool of this
 * kind. `allowed === null` ⇒ every implicit bundle (legacy/unscoped key) — but
 * NEVER an explicit-only capability, which requires literal membership.
 * Un-bundled kinds (capability `null`) are always allowed.
 */
export function toolKindAllowedByCapabilities(
  kind: string,
  allowed: readonly Capability[] | null,
): boolean {
  const cap = capabilityForToolKind(kind);
  if (cap === null) return true;
  if (allowed === null) return !EXPLICIT_ONLY_CAPABILITIES.has(cap);
  return allowed.includes(cap);
}
