/**
 * Server-side derivation of "model follows collections": resolve any
 * `embedding_model_single` parameter flagged `deriveFromCollections` from the
 * named `collection_list` param's collections.
 *
 * Uploaded files and a server's collections are searched together; picking the
 * collections' own model means a file lands in the same vector space as the
 * corpus it blends with. This runs at save/provision (before schema
 * validation) and patches the value in; the upload path then reads it off the
 * materialized intake tool unchanged. A no-op when the collection param is empty
 * (then the operator picks the model directly — e.g. a file-workbench server
 * with no pinned collections).
 *
 * When the collections share one model, that model is derived. When they span
 * models (legal — search groups collections by model at query time), there is
 * no single "their model", so the deployment-default embedding model is used
 * for uploads instead.
 *
 * Collection params hold SLUGS at this layer (the form/wire shape); we resolve
 * slugs → embedding model directly. Throws on unknown slug.
 */
import { inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection } from "@/lib/db/schema";
import { loadDefaultEmbeddingModel } from "@/lib/providers/embedding-models";
import type { McpTemplate, McpTemplateParameter } from "./types";

/**
 * Whether a parameter is "in play" given the current values: a param with no
 * `dependsOn` always is; one nested under a boolean toggle is only in play when
 * that toggle is on (a locked toggle is on iff its defaultValue isn't false).
 * Used to avoid filling/deriving a value for a field hidden behind an off
 * toggle (e.g. a paired knowledge MCP with file upload disabled).
 */
export function isParamActive(
  template: McpTemplate,
  decl: McpTemplateParameter,
  values: Record<string, unknown>,
): boolean {
  if (!decl.dependsOn) return true;
  const controller = template.parameters[decl.dependsOn];
  if (controller?.type !== "boolean") return true;
  return controller.locked ? controller.defaultValue !== false : values[decl.dependsOn] === true;
}

export async function deriveCollectionBoundModels(
  template: McpTemplate,
  rawValues: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const out = { ...rawValues };
  for (const [key, decl] of Object.entries(template.parameters)) {
    if (decl.type !== "embedding_model_single" || !decl.deriveFromCollections) continue;
    // Only derive when the field is actually in play (its toggle is on) —
    // otherwise a server with collections but file upload disabled (e.g. a
    // paired knowledge MCP) would get a stray model id written in.
    if (!isParamActive(template, decl, out)) continue;
    const colValue = out[decl.deriveFromCollections];
    const slugs = Array.isArray(colValue)
      ? colValue.filter((s): s is string => typeof s === "string" && s.length > 0)
      : [];
    if (slugs.length === 0) continue; // no collections → operator-picked field
    const wanted = [...new Set(slugs)];
    const rows = await db
      .select({ slug: collection.slug, embeddingModelId: collection.embeddingModelId })
      .from(collection)
      .where(inArray(collection.slug, wanted));
    if (rows.length !== wanted.length) {
      const found = new Set(rows.map((r) => r.slug));
      const missing = wanted.filter((s) => !found.has(s));
      throw new Error(`collection(s) not found: ${missing.join(", ")}`);
    }
    const first = rows[0]!.embeddingModelId;
    if (rows.some((r) => r.embeddingModelId !== first)) {
      // Mixed-model collection set: no single model to inherit — fall back to
      // the deployment default for uploaded files.
      const fallback = await loadDefaultEmbeddingModel();
      if (!fallback) {
        throw new Error(
          "collections span embedding models and no default embedding model is configured — set a default at /providers",
        );
      }
      out[key] = fallback.id;
      continue;
    }
    out[key] = first;
  }
  return out;
}
