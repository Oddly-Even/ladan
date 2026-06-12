/**
 * Per-tool OTel instrumentation for an McpServer instance.
 *
 * Each `registerTool(name, config, callback)` call on a freshly-built
 * McpServer is intercepted so that its callback runs inside a
 * dedicated `mcp.tool.handler` span. The span carries the tool name as
 * `mcp.tool.name` attribute and records exceptions when the handler
 * throws.
 *
 * Why patch the server vs. wrap each tool's `register()`:
 *   - Single point of instrumentation — every tool kind (search,
 *     file-workbench's qa/summarize/query_table, future tools) gets
 *     wrapped without per-tool code changes.
 *   - Wrap site is well-defined: each call to McpServer in
 *     `createMcpServerInstance` is patched immediately after `new`, so
 *     all `tool.register(server)` calls see the patched version.
 *
 * No-op overhead when no OTel SDK is registered: the global tracer is
 * the noop tracer and `startActiveSpan` short-circuits.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { recordSpanError, tracer } from "@/lib/otel";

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

export function instrumentToolHandlers(
  server: McpServer,
  opts: InstrumentToolHandlersOptions = {},
): void {
  // The SDK's `registerTool` is overloaded (variants for inputSchema /
  // outputSchema / annotations). We don't need to thread that types
  // through here — runtime, every overload ends `…, callback)`. So we
  // erase the types at the patch site and trust the runtime contract.
  type Variadic = (...args: unknown[]) => unknown;
  const original = (server.registerTool as unknown as Variadic).bind(server);

  const wrapped: Variadic = (...args: unknown[]) => {
    if (args.length < 2) return original(...args);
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
    return original(...patched);
  };

  (server as unknown as { registerTool: Variadic }).registerTool = wrapped;
}
