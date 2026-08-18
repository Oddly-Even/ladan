/**
 * The single seam through which tool registration is intercepted.
 *
 * The SDK's `registerTool` is overloaded (variants for inputSchema /
 * outputSchema / annotations), so interceptors work over the erased argument
 * tuple and trust ONE runtime contract, stated here once: every overload ends
 * `(…, callback)` and returns a tool handle. Interceptors compose as nested
 * proxies — the underlying `McpServer` object is never mutated, and a surface
 * handed to `tool.register(...)` behaves exactly like the server for every
 * other member (`registerResource`, `server.server`, ext-apps helpers, …).
 *
 * Consumers: `instrument.ts` (OTel span per handler), `exposure.ts`
 * (member-handle/handler capture for discovery + code mode), `plan-stub.ts`
 * (plan-mode deferral stubs). When the SDK's registration API changes (v2),
 * this module is the only place that touches its runtime shape.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

export type Variadic = (...args: unknown[]) => unknown;

/**
 * Sees the raw `registerTool` argument tuple and the next layer as a plain
 * function. An interceptor may rewrite the tuple before forwarding, or skip
 * `next` entirely (off-wire capture) and return its own handle.
 */
export type RegisterToolInterceptor = (args: unknown[], next: Variadic) => unknown;

/**
 * A registration surface: the server with `registerTool` routed through
 * `interceptor`. Interceptors nest — the outermost surface's interceptor
 * runs first and forwards into the next layer via `next`.
 */
export function interceptRegisterTool(
  server: McpServer,
  interceptor: RegisterToolInterceptor,
): McpServer {
  return new Proxy(server, {
    get(target, prop) {
      if (prop === "registerTool") {
        const next = (target.registerTool as unknown as Variadic).bind(target);
        const intercepted: Variadic = (...args) => interceptor(args, next);
        return intercepted as unknown as McpServer["registerTool"];
      }
      const value = Reflect.get(target, prop) as unknown;
      return typeof value === "function" ? (value as Variadic).bind(target) : value;
    },
  });
}
