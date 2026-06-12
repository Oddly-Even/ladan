/**
 * Build a per-template Zod schema for parameter validation. The operator's
 * supplied values land in `mcp_server.parameter_values`; we Zod-validate
 * against the template's declared parameter shape on every create/update.
 *
 * Secret parameters are accepted in their CLEARTEXT form here — encryption
 * happens at the service layer just before insert. Stored values use a
 * `{ __encrypted: <base64> }` envelope so the read path can distinguish
 * "already encrypted" from "needs encryption".
 */
import { z } from "zod";
import type { McpTemplate } from "./types";

export type ParameterValueMap = Record<string, unknown>;

export function buildParameterSchema(template: McpTemplate): z.ZodType<ParameterValueMap> {
  const shape: Record<string, z.ZodTypeAny> = {};

  for (const [key, decl] of Object.entries(template.parameters)) {
    let schema: z.ZodTypeAny;

    switch (decl.type) {
      case "collection_list": {
        let arr = z.array(z.string().min(1));
        if (decl.minItems !== undefined) arr = arr.min(decl.minItems);
        schema = arr;
        break;
      }
      case "collection_single":
        schema = z.string().min(1);
        break;
      case "secret":
        schema = z.string().min(1);
        break;
      case "string": {
        let s = z.string();
        if (decl.pattern) s = s.regex(new RegExp(decl.pattern));
        schema = s;
        break;
      }
      case "number": {
        let n = z.number().int();
        if (decl.min !== undefined) n = n.min(decl.min);
        if (decl.max !== undefined) n = n.max(decl.max);
        schema = n;
        break;
      }
      case "boolean":
        schema = z.boolean();
        break;
      case "completion_model_single":
        // Stored value is a completion_model.id (UUID). Existence is
        // verified at the action layer via assertCompletionModelExists.
        schema = z.uuid();
        break;
      case "embedding_model_single":
        // Stored value is an embedding_model.id (UUID).
        schema = z.uuid();
        break;
      case "rerank_model_single":
        // Stored value is a rerank_model.id (UUID).
        schema = z.uuid();
        break;
      case "transcription_model_single":
        // Stored value is a transcription_model.id (UUID).
        schema = z.uuid();
        break;
      case "municipality":
        // Same wire shape as a string — the picker enforces "from the
        // registry" client-side, but we don't enforce membership here so
        // operators can save a free-text fallback when the registry is
        // out of date.
        schema = z.string().min(1);
        break;
    }

    const required = "required" in decl ? decl.required !== false : false;
    // Optional params treat "" as "not provided": the create dialog seeds
    // string fields with "", which must not hit a pattern/min(1) constraint.
    shape[key] = required
      ? schema
      : z.preprocess((v) => (v === "" ? undefined : v), schema.optional());
  }

  // `.strip()` (Zod default) silently drops keys the template no longer
  // declares — important for template evolution. The materialize step only
  // reads keys the template names, so leftover values are inert until the
  // next operator save strips them off.
  return z.object(shape).strip() as unknown as z.ZodType<ParameterValueMap>;
}
