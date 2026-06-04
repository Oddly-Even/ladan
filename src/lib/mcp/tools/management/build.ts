/**
 * Translate a management registry entry into a live `ToolDefinition`. The
 * handler: builds an `AuthzContext` from the caller (deny when absent →
 * fail-safe for a misconfigured `none`-auth server), validates the wire args
 * through the entry's `parse`, gates destructive ops behind an elicitation
 * confirm (or an explicit `confirm: true` arg), runs the shared command, and
 * formats the result.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { ElicitResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { authzFromActor, AuthzError } from "@/lib/auth/authz-context";
import type { ToolContext } from "@/lib/mcp/templates/types";
import type { ToolDefinition } from "@/lib/mcp/types";
import type { ManagementOp } from "./types";
import { MANAGEMENT_OUTPUT_SCHEMAS } from "./output-schemas";
import { confirmElicitParams, isConfirmAccepted, needsConfirmResult, textResult } from "./confirm";

const CONFIRM_FIELD: Record<string, z.ZodTypeAny> = {
  confirm: z
    .boolean()
    .optional()
    .describe(
      "Set true to perform this destructive action without an interactive prompt (required when the client can't show one).",
    ),
};

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Turn the two recurring agent mistakes into self-correcting errors instead of a
 * bare zod message: calling a slug-keyed op with the UUID `id` from a list
 * result, and handing apply_config/plan_config a spec without the `spec` wrapper.
 */
export function argHint(op: ManagementOp, raw: unknown): string | null {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  if ("slug" in op.inputSchema && r.slug === undefined && typeof r.id === "string") {
    return "this tool is keyed by `slug` (as returned by list_mcp_servers / list_collections), not the UUID `id`";
  }
  if ("spec" in op.inputSchema && r.spec === undefined) {
    return "pass the LadanConfigSpec under a `spec` key: { spec: <the spec object>, prune?, confirm? }";
  }
  return null;
}

function formatResult(result: unknown): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(result ?? null, null, 2) }],
    structuredContent: { result: result ?? null },
  };
}

export type BuildManagementToolArgs = {
  toolName: string;
  op: ManagementOp;
  ctx: ToolContext;
};

export function buildManagementTool(args: BuildManagementToolArgs): ToolDefinition {
  const { op, ctx } = args;
  const inputSchema: Record<string, z.ZodTypeAny> = op.destructive
    ? { ...op.inputSchema, ...CONFIRM_FIELD }
    : op.inputSchema;
  const annotations = {
    readOnlyHint: op.readOnly,
    destructiveHint: op.destructive ?? false,
    idempotentHint: op.readOnly,
    openWorldHint: false,
  } as const;

  return {
    name: args.toolName,
    title: op.title,
    description: op.description,
    annotations,
    inputSchema,
    outputSchema:
      op.outputSchema ?? (MANAGEMENT_OUTPUT_SCHEMAS as Record<string, z.ZodTypeAny>)[op.name],
    register(server: McpServer) {
      server.registerTool(
        args.toolName,
        { title: op.title, description: op.description, inputSchema, annotations },
        async (raw, extra) => {
          let authz;
          try {
            authz = authzFromActor(ctx.actor);
          } catch (err) {
            if (err instanceof AuthzError) return textResult(`Forbidden: ${err.message}`, true);
            throw err;
          }

          let parsed: unknown;
          try {
            parsed = op.parse(raw);
          } catch (err) {
            const hint = argHint(op, raw);
            return textResult(
              `Invalid arguments: ${errMessage(err)}${hint ? ` — ${hint}` : ""}`,
              true,
            );
          }

          if (op.destructive && (raw as { confirm?: unknown }).confirm !== true) {
            const summary = op.confirmSummary?.(parsed) ?? `Run ${op.name}.`;
            const canElicit =
              ctx.supportsElicitation && server.server.getClientCapabilities()?.elicitation;
            if (!canElicit) return needsConfirmResult(summary);
            try {
              const res = await extra.sendRequest(
                { method: "elicitation/create", params: confirmElicitParams(summary) },
                ElicitResultSchema,
                { signal: extra.signal },
              );
              if (!isConfirmAccepted(res)) return textResult(`Cancelled: ${summary}`);
            } catch {
              // Roundtrip unsupported / cancelled at the transport — require the arg.
              return needsConfirmResult(summary);
            }
          }

          try {
            const result = await op.run(authz, parsed);
            return formatResult(result);
          } catch (err) {
            return textResult(errMessage(err), true);
          }
        },
      );
    },
  };
}
