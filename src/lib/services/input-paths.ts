/**
 * What a service needs before it can serve anything.
 *
 * A service used to require durable knowledge, full stop: no kunskapsyta, no
 * publish. That was a property of the old endpoint model, not of the product.
 * Some services genuinely have no corpus — an operator uploads a spreadsheet
 * into the chat, the service analyses it, and nothing is retained. Those are
 * publishable, and the gate has to say so.
 *
 * The rule is per-capability. A capability either reads a durable corpus (and
 * therefore needs at least one collection) or it works on what the caller
 * brings (and needs none). `requiresCollections` folds a service's declared
 * bundle set into the one question the publish gate asks.
 *
 * Separately, some capabilities need a MODEL to exist on the deployment. Those
 * are runtime prerequisites, not input paths: a service declaring `audio` with
 * no transcription model registered would publish an endpoint whose audio tools
 * silently never materialize (see `runtimeToolResolver`). Catching that at
 * publish time turns a confusing empty surface into a clear message.
 *
 * Pure — no DB access, so the publish gate, the lifecycle fold, and the builder
 * all fold through the same functions. Source: docs/services.md.
 */
import { SERVICE_CAPABILITIES } from "@/lib/schemas/service";

type ServiceCapability = (typeof SERVICE_CAPABILITIES)[number];

/**
 * Capabilities that read a DURABLE corpus. Every one of these materializes
 * collection-bearing tools, so with zero collections it emits nothing.
 */
export const COLLECTION_BACKED_CAPABILITIES = [
  "knowledge",
  "deep_retrieve",
  "overview",
  "deep_research",
  "introspection",
  "tabular",
  "ingest",
  "feeds",
  "eservices",
] as const satisfies readonly ServiceCapability[];

/**
 * Capabilities that work on what the CALLER brings, or on an external corpus
 * Ladan does not own. These publish with no kunskapsyta at all.
 */
export const COLLECTIONLESS_CAPABILITIES = [
  "file_workbench",
  "audio",
  "dataportal",
] as const satisfies readonly ServiceCapability[];

const COLLECTION_BACKED = new Set<string>(COLLECTION_BACKED_CAPABILITIES);
const COLLECTIONLESS = new Set<string>(COLLECTIONLESS_CAPABILITIES);

/**
 * Does this capability set need at least one knowledge space? True as soon as
 * ONE declared capability reads a durable corpus. An empty capability set
 * requires nothing (there is nothing to serve yet — the behavior gate catches
 * that separately).
 */
export function requiresCollections(capabilities: readonly string[]): boolean {
  return capabilities.some((capability) => COLLECTION_BACKED.has(capability));
}

/** The ways content reaches a service, as the builder and the checklist name them. */
export type ServiceInputPath = "durable" | "ephemeral" | "external";

/**
 * Which input paths a service's declared capabilities actually open, and
 * whether the declaration is satisfiable as it stands.
 */
export type ServiceInputPaths = {
  paths: ServiceInputPath[];
  /** True when a durable path is declared but no collection backs it yet. */
  missingCollections: boolean;
};

export function resolveInputPaths(
  capabilities: readonly string[],
  collectionCount: number,
): ServiceInputPaths {
  const paths: ServiceInputPath[] = [];
  const needsCorpus = requiresCollections(capabilities);
  if (needsCorpus) paths.push("durable");
  if (capabilities.some((c) => c === "file_workbench" || c === "audio")) paths.push("ephemeral");
  if (capabilities.includes("dataportal")) paths.push("external");
  return { paths, missingCollections: needsCorpus && collectionCount === 0 };
}

/** A deployment-level model a declared capability needs in order to materialize. */
export type RuntimePrerequisite = "completion" | "transcription" | "embedding";

/**
 * The models this capability set needs registered on the deployment for its
 * tools to materialize AT ALL. Mirrors the hard gates in `runtimeToolResolver`.
 *
 * Only hard gates count. `file_workbench` without a completion model still
 * emits intake, listing, deletion, and the tabular tools — it just loses
 * qa/summarize — so a completion model is not a prerequisite for it. Without a
 * default EMBEDDING model the whole workbench is skipped, which is.
 */
export function resolveRuntimePrerequisites(
  capabilities: readonly string[],
): RuntimePrerequisite[] {
  const out: RuntimePrerequisite[] = [];
  // The synthesis ladder emits nothing without a completion model.
  if (
    capabilities.some((c) => c === "deep_retrieve" || c === "overview" || c === "deep_research")
  ) {
    out.push("completion");
  }
  if (capabilities.includes("audio")) out.push("transcription");
  // Uploaded files are chunked and embedded on intake; with no default
  // embedding model the workbench is not built.
  if (capabilities.some((c) => c === "file_workbench" || c === "audio")) out.push("embedding");
  return out;
}

/** True when the capability is one this module knows to be collection-less. */
export function isCollectionlessCapability(capability: string): boolean {
  return COLLECTIONLESS.has(capability);
}
