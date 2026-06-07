/**
 * Module expansion — the Terraform-module layer over templates. A `modules[]`
 * entry instantiates a template by id with `with` inputs, expanding (before
 * plan/apply) into concrete spec resources. Expansion is driven by
 * `template.setup`, generalizing `src/lib/mcp/template-setup.ts`:
 *
 *   - `parameter_form` (knowledge, grounding, management) → one template
 *     mcp server whose parameterValues are the `with` inputs.
 *   - `collection_source` (open-eplatform, feeds) → a dedicated collection + a
 *     crawl source (using the setup's requiredCrawlType + sourceDefaults) + the
 *     template mcp server bound to that collection.
 *
 * Expansion is a pure, deterministic function of the inputs, so a
 * module-authored spec compares and round-trips like any other document. The
 * result is re-validated through the spec schema. Export is flat (never
 * re-emits modules).
 *
 * Source: src/lib/mcp/templates (getMcpTemplate), template setup types.
 */
import { LadanConfigSpecSchema, type LadanConfigSpec } from "./spec";
import { getMcpTemplate } from "@/lib/mcp/templates";
import "@/mcp-templates"; // side-effect: register the built-in templates

/** Keys in `with` consumed by the module wrapper itself (not template params). */
const RESERVED = new Set(["name", "url", "collection", "embeddingModel"]);

function templateParams(withVals: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(withVals).filter(([k]) => !RESERVED.has(k)));
}

function displayName(withVals: Record<string, unknown>, fallback: string): string {
  return typeof withVals.name === "string" && withVals.name.length > 0 ? withVals.name : fallback;
}

/**
 * Parse a raw spec and expand its `modules[]` into concrete resources. Returns a
 * validated spec with `modules` cleared. Idempotent: an already-expanded spec
 * (no modules) is returned as-is after validation.
 */
export function expandSpec(rawSpec: unknown): LadanConfigSpec {
  const spec = LadanConfigSpecSchema.parse(rawSpec);
  if (spec.modules.length === 0) return spec;

  const collections: unknown[] = [...spec.collections];
  const crawlSources: unknown[] = [...spec.crawlSources];
  const mcpServers: unknown[] = [...spec.mcpServers];

  for (const mod of spec.modules) {
    const template = getMcpTemplate(mod.use);
    if (!template) throw new Error(`unknown module template: "${mod.use}"`);
    const withVals = mod.with;
    const setup = template.setup;

    if (!setup || setup.kind === "parameter_form") {
      mcpServers.push({
        kind: "template",
        slug: mod.name,
        name: displayName(withVals, mod.name),
        templateId: mod.use,
        parameterValues: templateParams(withVals),
      });
      continue;
    }

    // collection_source: dedicated collection + source + bound server.
    const collectionSlug = typeof withVals.collection === "string" ? withVals.collection : mod.name;
    collections.push({
      slug: collectionSlug,
      name: displayName(withVals, collectionSlug),
      ...(withVals.embeddingModel !== undefined ? { embeddingModel: withVals.embeddingModel } : {}),
    });
    if (typeof withVals.url === "string") {
      crawlSources.push({
        url: withVals.url,
        crawlType: setup.requiredCrawlType,
        depth: setup.sourceDefaults.depth,
        crawlScope: setup.sourceDefaults.crawlScope,
        indexLinkedFiles: setup.sourceDefaults.indexLinkedFiles,
        excludeUrlPatterns: setup.sourceDefaults.excludeUrlPatterns ?? [],
        collections: [collectionSlug],
        // Mirror the wizard: a newly provisioned collection_source crawls now.
        runOnCreate: true,
      });
    }
    mcpServers.push({
      kind: "template",
      slug: mod.name,
      name: displayName(withVals, mod.name),
      templateId: mod.use,
      parameterValues: { ...templateParams(withVals), [setup.collectionParam]: collectionSlug },
    });
  }

  return LadanConfigSpecSchema.parse({
    ...spec,
    modules: [],
    collections,
    crawlSources,
    mcpServers,
  });
}
