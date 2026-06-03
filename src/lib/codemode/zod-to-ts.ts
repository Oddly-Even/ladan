/**
 * Render a tool's Zod input shape into a TypeScript type, for the code-mode
 * `search_docs` payload. Goes Zod → JSON Schema (Zod v4's built-in
 * `z.toJSONSchema`, `io: "input"` so defaulted fields read as optional) → TS,
 * rather than walking Zod internals, which churn across versions.
 *
 * Covers the constructs the MCP tool schemas actually use: string / number /
 * boolean / enum / array / nested object / optional / default / nullable /
 * union / record. Anything unrecognized renders as `unknown`.
 */
import { z } from "zod";

type JsonSchema = {
  type?: string | string[];
  description?: string;
  enum?: unknown[];
  const?: unknown;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  additionalProperties?: boolean | JsonSchema;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
};

const INDENT = "  ";

function quoteLiteral(v: unknown): string {
  if (typeof v === "string") return JSON.stringify(v);
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (v === null) return "null";
  return "unknown";
}

function isObjectType(s: JsonSchema): boolean {
  return (
    s.type === "object" ||
    (Array.isArray(s.type) && s.type.includes("object")) ||
    s.properties !== undefined
  );
}

function scalarType(t: string): string {
  switch (t) {
    case "string":
      return "string";
    case "integer":
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    case "null":
      return "null";
    default:
      return "unknown";
  }
}

export function jsonSchemaToTs(schema: JsonSchema, depth = 0): string {
  if (schema.const !== undefined) return quoteLiteral(schema.const);
  if (schema.enum && schema.enum.length > 0) {
    return schema.enum.map(quoteLiteral).join(" | ");
  }
  const variants = schema.anyOf ?? schema.oneOf;
  if (variants && variants.length > 0) {
    return variants.map((v) => jsonSchemaToTs(v, depth)).join(" | ");
  }

  // `type` may be an array (e.g. nullable → ["string", "null"]).
  if (Array.isArray(schema.type)) {
    const parts = schema.type.map((t) =>
      t === "object" || t === "array"
        ? jsonSchemaToTs({ ...schema, type: t }, depth)
        : scalarType(t),
    );
    return parts.join(" | ");
  }

  if (schema.type === "array") {
    const inner = schema.items ? jsonSchemaToTs(schema.items, depth) : "unknown";
    return /[ |&]/.test(inner) ? `Array<${inner}>` : `${inner}[]`;
  }

  if (isObjectType(schema)) {
    const props = schema.properties ?? {};
    const keys = Object.keys(props);
    if (keys.length === 0) {
      if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
        return `Record<string, ${jsonSchemaToTs(schema.additionalProperties, depth)}>`;
      }
      return "Record<string, unknown>";
    }
    const required = new Set(schema.required ?? []);
    const pad = INDENT.repeat(depth + 1);
    const closePad = INDENT.repeat(depth);
    const lines: string[] = [];
    for (const key of keys) {
      const prop = props[key];
      if (!prop) continue;
      if (prop.description) {
        lines.push(
          `${pad}/** ${prop.description.replace(/\*\//g, "*\\/").replace(/\s+/g, " ").trim()} */`,
        );
      }
      const opt = required.has(key) ? "" : "?";
      lines.push(`${pad}${key}${opt}: ${jsonSchemaToTs(prop, depth + 1)};`);
    }
    return `{\n${lines.join("\n")}\n${closePad}}`;
  }

  if (typeof schema.type === "string") return scalarType(schema.type);
  return "unknown";
}

/**
 * Render the `args` object type for a tool from its Zod raw shape. Returns
 * `null` when the tool takes no arguments (so callers can emit `function f()`).
 */
export function argsTypeFromShape(shape: Record<string, z.ZodTypeAny>, depth = 0): string | null {
  if (Object.keys(shape).length === 0) return null;
  const json = z.toJSONSchema(z.object(shape), { io: "input" }) as JsonSchema;
  return jsonSchemaToTs(json, depth);
}

/**
 * Render any full Zod schema (object, array, union, …) to a TS type. Used for
 * code-mode return types, which — unlike argument shapes — are commonly arrays
 * or unions, not just objects. Models the JSON-serialized result the guest sees
 * (`io: "output"`); anything without a JSON Schema representation renders as
 * `unknown` rather than throwing.
 */
export function tsTypeFromSchema(schema: z.ZodTypeAny, depth = 0): string {
  const json = z.toJSONSchema(schema, {
    io: "output",
    unrepresentable: "any",
    override: (ctx: { zodSchema: unknown; jsonSchema: Record<string, unknown> }) => {
      // `Date` serializes to an ISO string on the MCP wire — render it as such
      // (it is otherwise unrepresentable in JSON Schema → `unknown`).
      const def = (ctx.zodSchema as { _zod?: { def?: { type?: string } } })._zod?.def;
      if (def?.type === "date") {
        for (const k of Object.keys(ctx.jsonSchema)) delete ctx.jsonSchema[k];
        ctx.jsonSchema.type = "string";
      }
    },
  }) as JsonSchema;
  return jsonSchemaToTs(json, depth);
}
