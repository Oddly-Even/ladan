/**
 * Per-tool OTel instrumentation, as a registration surface.
 *
 * Every `registerTool(name, config, callback)` that flows through the
 * returned surface has its callback wrapped in a dedicated
 * `mcp.tool.handler` span. The span carries the tool name as
 * `mcp.tool.name` attribute and records exceptions when the handler throws.
 *
 * Why one surface vs. wrapping each tool's `register()`: single point of
 * instrumentation — every tool kind (search, file-workbench's
 * qa/summarize/query_table, future tools) gets wrapped without per-tool code
 * changes. `createMcpServerInstance` builds this surface right after `new
 * McpServer(...)` and hands it to every registration path, so all
 * `tool.register(surface)` calls are covered.
 *
 * No-op overhead when no OTel SDK is registered: the global tracer is the
 * noop tracer and `startActiveSpan` short-circuits.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { recordSpanError, tracer } from "@/lib/otel";
import { interceptRegisterTool, type Variadic } from "./register";

export type InstrumentToolHandlersOptions = {
  /**
   * The resolved api_key (grant) id of the caller, when one authenticated the
   * connection. Stamped as `ladan.api_key_id` so per-grant adoption questions
   * ("is grant X using `what_i_can_help_with`?") are answerable in Langfuse —
   * zero-LLM metadata tools never produce `usage_event` rows, so the span is
   * the only per-grant signal they have.
   */
  apiKeyId?: string | null;
};

/** The server with every registered tool handler wrapped in an OTel span. */
export function instrumentedToolSurface(
  server: McpServer,
  opts: InstrumentToolHandlersOptions = {},
): McpServer {
  return interceptRegisterTool(server, (args, next) => {
    if (args.length < 2) return next(...args);
    const name = args[0] as string;
    const callback = args[args.length - 1] as Variadic;
    const wrappedCallback: Variadic = async (...callArgs: unknown[]) => {
      return tracer.startActiveSpan(
        "mcp.tool.handler",
        {
          attributes: {
            "mcp.tool.name": name,
            // Surface each tool call as a Langfuse "tool" observation under the
            // request trace. The `langfuse.*` attr also keeps this span past the
            // default LLM-only export filter (see src/lib/otel/bootstrap.ts).
            "langfuse.observation.type": "tool",
            "langfuse.observation.name": name,
            ...(opts.apiKeyId ? { "ladan.api_key_id": opts.apiKeyId } : {}),
          },
        },
        async (span) => {
          try {
            return await callback(...callArgs);
          } catch (err) {
            recordSpanError(span, err);
            throw err;
          } finally {
            span.end();
          }
        },
      );
    };
    const patched = [...args];
    patched[patched.length - 1] = wrappedCallback;
    return next(...patched);
  });
}
