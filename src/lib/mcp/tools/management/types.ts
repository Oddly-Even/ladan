/**
 * Management tool kind — exposes the operator command layer
 * (`src/lib/commands/**`) as focused MCP tools so an agent can manage Ladan
 * (collections, sources, MCP servers, API keys, providers/models, users,
 * evaluations, files) the same way the web UI does. Both views call the same
 * commands; only the actor differs (operator session vs admin api-key).
 *
 * One tool *kind* (`management_op`) backs every operation: the template
 * materializes one def per registry entry, and the builder looks the entry up
 * by name to wire its input schema + handler. Adding an operation is a single
 * registry entry — no new kind, no stored tool rows.
 */
import { z } from "zod";
import type { AuthzContext } from "@/lib/auth/authz-context";

export const MANAGEMENT_OP_KIND = "management_op" as const;

export type ZodShape = Record<string, z.ZodTypeAny>;

export type ManagementOp<T = unknown> = {
  /** Stable registry key === default wire tool name (e.g. "create_collection"). */
  name: string;
  /** Coarse resource family, for grouping/search only. */
  resource: string;
  title: string;
  /** LLM-facing description (English only, per i18n rules for MCP surfaces). */
  description: string;
  /** Reads nothing; sets `readOnlyHint`. List/get ops are read-only. */
  readOnly: boolean;
  /** Irreversible or access-revoking; gated by an elicitation confirm. */
  destructive?: boolean;
  /** Wire input schema (LLM-facing). The command re-validates via `parse`. */
  inputSchema: ZodShape;
  /**
   * Optional result schema modeling the JSON-serialized return (dates/decimals
   * are strings on the wire). Code mode's `search_docs` renders it as the tool's
   * `Promise<…>` return type. See `./output-schemas.ts`.
   */
  outputSchema?: z.ZodTypeAny;
  /** Validate the raw wire args into the typed shape the command expects. */
  parse: (raw: unknown) => T;
  /** One-line summary shown in the destructive confirm prompt. */
  confirmSummary?: (args: T) => string;
  /**
   * Optional custom text rendering of the result for the `content` block.
   * Most ops are served well by the generic `renderResultText` markdown
   * renderer; declare this only when an op's shape needs bespoke prose.
   * `structuredContent` always carries the raw result regardless.
   */
  present?: (result: unknown) => string;
  /** Execute the operation through the shared command, with typed input. */
  run: (authz: AuthzContext, args: T) => Promise<unknown>;
};

/**
 * Identity helper that erases the generic for storage in the registry array
 * while type-checking each definition site: TS infers `T` from `parse`'s
 * return and checks `run`/`confirmSummary` against it.
 */
export function defineOp<T>(def: ManagementOp<T>): ManagementOp {
  return def as ManagementOp;
}

type OpBase = { name: string; resource: string; title: string; description: string };

/** No-argument read op (`list_*`). */
export function listOp(
  base: OpBase,
  run: (authz: AuthzContext) => Promise<unknown>,
  output?: z.ZodTypeAny,
): ManagementOp {
  return defineOp<Record<string, never>>({
    ...base,
    readOnly: true,
    inputSchema: {},
    outputSchema: output,
    parse: () => ({}),
    run: (authz) => run(authz),
  });
}

/** Single named string argument (id / slug / setId / …). */
export function argOp(
  base: OpBase,
  field: string,
  fieldSchema: z.ZodType<string>,
  opts: {
    readOnly?: boolean;
    destructive?: boolean;
    confirmSummary?: (v: string) => string;
    output?: z.ZodTypeAny;
  },
  run: (authz: AuthzContext, value: string) => Promise<unknown>,
): ManagementOp {
  const shape: ZodShape = { [field]: fieldSchema };
  const schema = z.object(shape);
  return defineOp<Record<string, string>>({
    ...base,
    readOnly: opts.readOnly ?? false,
    destructive: opts.destructive,
    inputSchema: shape,
    outputSchema: opts.output,
    parse: (raw) => schema.parse(raw) as Record<string, string>,
    confirmSummary: opts.confirmSummary ? (a) => opts.confirmSummary!(a[field]!) : undefined,
    run: (authz, a) => run(authz, a[field]!),
  });
}

/** Whole-input-is-one-schema op (typically `create_*`). */
export function bodyOp<S extends z.ZodTypeAny>(
  base: OpBase,
  schema: S,
  inputSchema: ZodShape,
  opts: {
    readOnly?: boolean;
    destructive?: boolean;
    confirmSummary?: (v: z.infer<S>) => string;
    output?: z.ZodTypeAny;
    /** Bespoke markdown rendering of the result; defaults to renderResultText. */
    present?: (result: unknown) => string;
  },
  run: (authz: AuthzContext, input: z.infer<S>) => Promise<unknown>,
): ManagementOp {
  return defineOp<z.infer<S>>({
    ...base,
    readOnly: opts.readOnly ?? false,
    destructive: opts.destructive,
    inputSchema,
    outputSchema: opts.output,
    parse: (raw) => schema.parse(raw),
    confirmSummary: opts.confirmSummary,
    present: opts.present,
    run,
  });
}

/** One path arg + a body schema flattened into the wire input (`update_*`). */
export function pathBodyOp<S extends z.ZodTypeAny>(
  base: OpBase,
  pathField: string,
  pathSchema: z.ZodType<string>,
  bodySchema: S,
  bodyInputShape: ZodShape,
  opts: {
    destructive?: boolean;
    confirmSummary?: (pathValue: string, body: z.infer<S>) => string;
    output?: z.ZodTypeAny;
  },
  run: (authz: AuthzContext, pathValue: string, body: z.infer<S>) => Promise<unknown>,
): ManagementOp {
  return defineOp<{ path: string; body: z.infer<S> }>({
    ...base,
    readOnly: false,
    destructive: opts.destructive,
    outputSchema: opts.output,
    inputSchema: { [pathField]: pathSchema, ...bodyInputShape },
    parse: (raw) => ({
      path: pathSchema.parse((raw as Record<string, unknown> | null)?.[pathField]),
      // bodySchema strips the path key (Zod drops unknown keys by default).
      body: bodySchema.parse(raw),
    }),
    confirmSummary: opts.confirmSummary ? (a) => opts.confirmSummary!(a.path, a.body) : undefined,
    run: (authz, { path, body }) => run(authz, path, body),
  });
}
