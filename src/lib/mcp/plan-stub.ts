/**
 * Plan-mode stand-ins for mutating tools — used by the playground chat's
 * planning pass (`planMode` in server.ts). The tool keeps its real identity
 * (name, title, description, input schema, annotations) so the model can
 * discover it and confirm argument shapes while planning, but the registered
 * callback defers instead of executing: the SDK still validates arguments
 * against the real input schema, and the result says the call was recorded
 * for the act pass. `structuredContent.plan_deferred` is how the chat route
 * tells a deferral from a real result (rendered as a "deferred" plan step
 * instead of done/error).
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolDefinition } from "./types";

/** Marker key the stub sets in `structuredContent`, read by the chat adapter. */
export const PLAN_DEFERRED_KEY = "plan_deferred";

/**
 * The deferral text the model reads. Written to stop the observed failure
 * mode: a model that keeps retrying a "failed" mutating call during planning
 * because the refusal never told it why or what to do instead.
 */
export function planStubMessage(name: string): string {
  return (
    `Plan mode: \`${name}\` changes state and was NOT executed — this is the read-only ` +
    `planning pass. Your arguments were validated and the call is recorded as a plan step; ` +
    `it will run for real in the act pass. Do not call it again now. Finish researching ` +
    `with read-only tools, then write the numbered plan including this call with these ` +
    `exact arguments.`
  );
}

/**
 * Wrap a tool definition so registering it installs a deferral stub instead of
 * the real callback. Same `registerTool` interception trick as
 * `captureMemberTools` (exposure.ts): every overload ends `…, cb)`. The
 * declared `outputSchema` is stripped from the registration config — the SDK
 * would otherwise validate the stub's deferral result against the tool's real
 * output shape. Composes with `captureMemberTools`: the captured handler is
 * then the stub, so discovery/code surfaces hold the deferral too.
 */
export function withPlanStub(tool: ToolDefinition): ToolDefinition {
  return {
    ...tool,
    register(server: McpServer) {
      type Variadic = (...args: unknown[]) => unknown;
      const original = (server.registerTool as unknown as Variadic).bind(server);
      const stubbing: Variadic = (...args: unknown[]) => {
        const config = args[1];
        if (config && typeof config === "object" && "outputSchema" in config) {
          const { outputSchema: _dropped, ...rest } = config as Record<string, unknown>;
          args[1] = rest;
        }
        args[args.length - 1] = () => ({
          content: [{ type: "text" as const, text: planStubMessage(tool.name) }],
          structuredContent: { [PLAN_DEFERRED_KEY]: true },
        });
        return original(...args);
      };
      (server as unknown as { registerTool: Variadic }).registerTool = stubbing;
      try {
        tool.register(server);
      } finally {
        (server as unknown as { registerTool: Variadic }).registerTool = original;
      }
    },
  };
}
