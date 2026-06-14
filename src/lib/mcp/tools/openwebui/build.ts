/**
 * Translate an OpenWebUI admin op into a live `ToolDefinition`. The
 * handler: validates the wire args via the op's `parse`, gates mutating ops
 * behind an elicitation confirm (or an explicit `confirm: true` arg — the
 * fallback used over the stateless OpenAPI projection OpenWebUI consumes),
 * loads + decrypts the connection at call time, then runs the op against a
 * fresh client and formats the result.
 *
 * Unlike the management builder there is no `AuthzContext`: these ops hit an
 * external system, not Ladan's DB. An api-key caller must literally carry the
 * explicit-only `openwebui_admin` capability (capability filtering already
 * hides these tools from other grants; the handler re-checks as
 * defense-in-depth). Operator (playground) actors pass.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { ElicitResultSchema } from "@modelcontextprotocol/sdk/types.js";
import type { ToolContext } from "@/lib/mcp/templates/types";
import type { ToolDefinition } from "@/lib/mcp/types";
import {
  confirmElicitParams,
  isConfirmAccepted,
  needsConfirmResult,
  textResult,
} from "@/lib/mcp/tools/management/confirm";
import { argProblemHint } from "@/lib/mcp/arg-hints";
import { createOpenWebUiClient } from "@/lib/openwebui/client";
import { loadConnectionSecret } from "@/lib/openwebui/connection";
import type { OpenWebUiOp } from "@/lib/openwebui/ops";
import { renderResultText } from "@/lib/mcp/render-text";

const CONFIRM_FIELD: Record<string, z.ZodTypeAny> = {
  confirm: z
    .boolean()
    .optional()
    .describe(
      "Set true to perform this change without an interactive prompt (required when the client can't show one).",
    ),
};

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Same two-channel shape as the management ops: markdown text + raw structured result. */
function formatResult(result: unknown): CallToolResult {
  return {
    content: [{ type: "text", text: renderResultText(result) }],
    structuredContent: { result: result ?? null },
  };
}

export type BuildOpenWebUiOpToolArgs = {
  toolName: string;
  op: OpenWebUiOp;
  connectionId: string;
  ctx: ToolContext;
  title?: string;
  description?: string;
};

export function buildOpenWebUiOpTool(args: BuildOpenWebUiOpToolArgs): ToolDefinition {
  const { op, connectionId, ctx } = args;
  const title = args.title ?? op.title;
  const description = args.description ?? op.description;
  const inputSchema: Record<string, z.ZodTypeAny> = op.requiresConfirm
    ? { ...op.inputSchema, ...CONFIRM_FIELD }
    : op.inputSchema;
  const annotations = {
    readOnlyHint: op.readOnly,
    destructiveHint: op.destructiveHint ?? false,
    idempotentHint: op.readOnly,
    openWorldHint: true,
  } as const;

  return {
    name: args.toolName,
    title,
    description,
    annotations,
    inputSchema,
    register(server: McpServer) {
      server.registerTool(
        args.toolName,
        { title, description, inputSchema, annotations },
        async (raw, extra) => {
          if (
            ctx.actor?.kind === "api-key" &&
            !(ctx.actor.capabilities ?? []).includes("openwebui_admin")
          ) {
            return textResult(
              "Forbidden: this grant does not carry the 'openwebui_admin' capability",
              true,
            );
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

          if (op.requiresConfirm && (raw as { confirm?: unknown }).confirm !== true) {
            const summary = op.confirmSummary?.(parsed) ?? `Run ${op.name}.`;
            const canElicit =
              ctx.supportsElicitation && server.server.getClientCapabilities()?.elicitation;
            if (!canElicit) return needsConfirmResult(summary);
            try {
              const res = await extra.sendRequest(
                {
                  method: "elicitation/create",
                  params: confirmElicitParams(summary, { destructive: true, locale: ctx.locale }),
                },
                ElicitResultSchema,
                { signal: extra.signal },
              );
              if (!isConfirmAccepted(res)) return textResult(`Cancelled: ${summary}`);
            } catch {
              return needsConfirmResult(summary);
            }
          }

          const conn = await loadConnectionSecret(connectionId);
          if (!conn) {
            return textResult(
              `OpenWebUI connection ${connectionId} no longer exists. Re-configure the server in the OpenWebUI integration settings.`,
              true,
            );
          }

          try {
            const client = createOpenWebUiClient(conn);
            const result = await op.run(client, parsed);
            return formatResult(result);
          } catch (err) {
            return textResult(errMessage(err), true);
          }
        },
      );
    },
  };
}
