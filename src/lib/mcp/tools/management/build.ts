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
import { argProblemHint } from "@/lib/mcp/arg-hints";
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

function formatResult(result: unknown): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(result ?? null, null, 2) }],
    structuredContent: { result: result ?? null },
  };
}

/**
 * Fallback confirmation summary when an op declares no `confirmSummary`:
 * title + the exact (compacted) argument object, so the operator approves the
 * concrete change, not an opaque op name.
 */
function defaultConfirmSummary(op: ManagementOp, args: unknown): string {
  const json = JSON.stringify(args ?? {});
  const compact = json.length > 300 ? `${json.slice(0, 300)}…` : json;
  return `${op.title} — ${compact}`;
}

export type BuildManagementToolArgs = {
  toolName: string;
  op: ManagementOp;
  ctx: ToolContext;
};

export function buildManagementTool(args: BuildManagementToolArgs): ToolDefinition {
  const { op, ctx } = args;
  // Strict surfaces (the admin chat) hide the `confirm` bypass field entirely —
  // the model never learns it exists; the operator click is the only path.
  const strict = ctx.confirmMutations === true;
  const inputSchema: Record<string, z.ZodTypeAny> =
    op.destructive && !strict ? { ...op.inputSchema, ...CONFIRM_FIELD } : op.inputSchema;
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
            // Explicit-only: an api-key actor must literally carry `management`
            // (capability filtering already hides these tools from other grants;
            // this is the defense-in-depth gate behind registration).
            authz = authzFromActor(ctx.actor, { requireCapability: "management" });
          } catch (err) {
            if (err instanceof AuthzError) return textResult(`Forbidden: ${err.message}`, true);
            throw err;
          }

          let parsed: unknown;
          try {
            parsed = op.parse(raw);
          } catch (err) {
            const hint = argProblemHint(Object.keys(inputSchema), raw);
            return textResult(
              `Invalid arguments: ${errMessage(err)}${hint ? ` — ${hint}` : ""}`,
              true,
            );
          }

          // Strict mode confirms EVERY mutation; normal mode only destructive ops.
          const mustConfirm = strict ? !op.readOnly : op.destructive === true;
          if (mustConfirm) {
            const destructive = op.destructive === true;
            const summary = op.confirmSummary?.(parsed) ?? defaultConfirmSummary(op, parsed);
            const canElicit =
              ctx.supportsElicitation && server.server.getClientCapabilities()?.elicitation;
            // `confirm: true` bypass: always honored in normal mode (wire
            // automation); in strict mode only as the no-elicitation degraded
            // fallback — when the operator chat is attached, elicitation is
            // available and the human always clicks.
            const bypass =
              (raw as { confirm?: unknown }).confirm === true && (!strict || !canElicit);
            if (!bypass) {
              if (!canElicit) return needsConfirmResult(summary, destructive);
              try {
                const res = await extra.sendRequest(
                  {
                    method: "elicitation/create",
                    params: confirmElicitParams(summary, { destructive }),
                  },
                  ElicitResultSchema,
                  { signal: extra.signal },
                );
                if (!isConfirmAccepted(res)) return textResult(`Cancelled: ${summary}`);
              } catch {
                // Roundtrip unsupported / cancelled at the transport — require the arg.
                return needsConfirmResult(summary, destructive);
              }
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
