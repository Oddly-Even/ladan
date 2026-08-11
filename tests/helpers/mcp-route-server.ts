/**
 * Serves the real MCP route handlers on a loopback socket so out-of-process MCP
 * clients — notably the MCP Inspector CLI — can drive them over actual
 * streamable HTTP. The route handlers are Web-standard `(Request) => Response`
 * functions; this bridges Node's `http` server to that contract.
 *
 * Both endpoint families are mounted, with the same precedence Next's App
 * Router gives them (the static `runtime` segment wins over `[slug]`):
 *   - `/mcp/runtime/{channelRef}`                        derived service-channel surface
 *   - `/mcp/runtime/{channelRef}/openapi.json`
 *   - `/mcp/runtime/{channelRef}/tools/{toolName}`
 *   - `/mcp/openwebui-admin/{connectionId}` (+ openapi/tools)  derived OpenWebUI-admin surface
 *   - `/mcp/{slug}`                                      configured `mcp_server` row / system mount
 *   - `/mcp/{slug}/openapi.json`
 *   - `/mcp/{slug}/tools/{toolName}`
 *
 * The handlers keep a process-local session map, so the bridge runs in the
 * same process as the test: sessions opened by the Inspector's `initialize`
 * are reused for the follow-up `tools/list` / `tools/call` within the same
 * Inspector invocation.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { DELETE, GET, OPTIONS, POST } from "@/app/mcp/[slug]/route";
import { GET as SLUG_OPENAPI } from "@/app/mcp/[slug]/openapi.json/route";
import { POST as SLUG_TOOL } from "@/app/mcp/[slug]/tools/[toolName]/route";
import {
  DELETE as RUNTIME_DELETE,
  GET as RUNTIME_GET,
  POST as RUNTIME_POST,
} from "@/app/mcp/runtime/[channelRef]/route";
import { GET as RUNTIME_OPENAPI } from "@/app/mcp/runtime/[channelRef]/openapi.json/route";
import { POST as RUNTIME_TOOL } from "@/app/mcp/runtime/[channelRef]/tools/[toolName]/route";
import {
  DELETE as OWUI_DELETE,
  GET as OWUI_GET,
  POST as OWUI_POST,
} from "@/app/mcp/openwebui-admin/[connectionId]/route";
import { GET as OWUI_OPENAPI } from "@/app/mcp/openwebui-admin/[connectionId]/openapi.json/route";
import { POST as OWUI_TOOL } from "@/app/mcp/openwebui-admin/[connectionId]/tools/[toolName]/route";

export type McpRouteServer = {
  /** Base origin, e.g. `http://127.0.0.1:54321`. */
  url: string;
  port: number;
  /** Full endpoint for a given server slug. */
  endpoint: (slug: string) => string;
  /** Full endpoint for a given service channel's runtime surface. */
  runtimeEndpoint: (channelRef: string) => string;
  close: () => Promise<void>;
};

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

function toWebRequest(req: IncomingMessage, body: Buffer): Request {
  const host = req.headers.host ?? "127.0.0.1";
  const url = new URL(req.url ?? "/", `http://${host}`);
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) for (const v of value) headers.append(key, v);
    else if (value !== undefined) headers.set(key, value);
  }
  const hasBody = req.method !== "GET" && req.method !== "HEAD" && body.length > 0;
  return new Request(url, {
    method: req.method,
    headers,
    body: hasBody ? body : undefined,
    // `duplex` is required by the Fetch spec whenever a body is present.
    ...(hasBody ? { duplex: "half" } : {}),
  } as RequestInit);
}

async function writeWebResponse(webRes: Response, res: ServerResponse): Promise<void> {
  res.statusCode = webRes.status;
  webRes.headers.forEach((value, key) => res.setHeader(key, value));
  if (webRes.body) {
    const reader = webRes.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(Buffer.from(value));
    }
  }
  res.end();
}

/** The parsed shape of an `/mcp/...` path, mirroring the App Router's segments. */
type Route =
  | { family: "runtime"; ref: string; leaf: "mcp" | "openapi" }
  | { family: "runtime"; ref: string; leaf: "tool"; toolName: string }
  | { family: "owui-admin"; connectionId: string; leaf: "mcp" | "openapi" }
  | { family: "owui-admin"; connectionId: string; leaf: "tool"; toolName: string }
  | { family: "slug"; slug: string; leaf: "mcp" | "openapi" }
  | { family: "slug"; slug: string; leaf: "tool"; toolName: string };

function parseRoute(pathname: string): Route | null {
  const parts = pathname.split("/").filter(Boolean).map(decodeURIComponent);
  if (parts[0] !== "mcp" || parts.length < 2) return null;
  // Static `runtime` segment wins over `[slug]`, exactly as Next resolves it.
  if (parts[1] === "runtime") {
    const ref = parts[2];
    if (!ref) return null;
    if (parts.length === 3) return { family: "runtime", ref, leaf: "mcp" };
    if (parts.length === 4 && parts[3] === "openapi.json")
      return { family: "runtime", ref, leaf: "openapi" };
    if (parts.length === 5 && parts[3] === "tools")
      return { family: "runtime", ref, leaf: "tool", toolName: parts[4]! };
    return null;
  }
  if (parts[1] === "openwebui-admin") {
    const connectionId = parts[2];
    if (!connectionId) return null;
    if (parts.length === 3) return { family: "owui-admin", connectionId, leaf: "mcp" };
    if (parts.length === 4 && parts[3] === "openapi.json")
      return { family: "owui-admin", connectionId, leaf: "openapi" };
    if (parts.length === 5 && parts[3] === "tools")
      return { family: "owui-admin", connectionId, leaf: "tool", toolName: parts[4]! };
    return null;
  }
  const slug = parts[1]!;
  if (parts.length === 2) return { family: "slug", slug, leaf: "mcp" };
  if (parts.length === 3 && parts[2] === "openapi.json")
    return { family: "slug", slug, leaf: "openapi" };
  if (parts.length === 4 && parts[2] === "tools")
    return { family: "slug", slug, leaf: "tool", toolName: parts[3]! };
  return null;
}

async function dispatch(route: Route, method: string, req: Request): Promise<Response> {
  if (route.family === "runtime") {
    const params = Promise.resolve({ channelRef: route.ref });
    if (route.leaf === "openapi") return RUNTIME_OPENAPI(req, { params });
    if (route.leaf === "tool") {
      return RUNTIME_TOOL(req, {
        params: Promise.resolve({ channelRef: route.ref, toolName: route.toolName }),
      });
    }
    const handler =
      method === "GET"
        ? RUNTIME_GET
        : method === "POST"
          ? RUNTIME_POST
          : method === "DELETE"
            ? RUNTIME_DELETE
            : null;
    if (!handler) return new Response("method not allowed", { status: 405 });
    return handler(req, { params });
  }
  if (route.family === "owui-admin") {
    const params = Promise.resolve({ connectionId: route.connectionId });
    if (route.leaf === "openapi") return OWUI_OPENAPI(req, { params });
    if (route.leaf === "tool") {
      return OWUI_TOOL(req, {
        params: Promise.resolve({ connectionId: route.connectionId, toolName: route.toolName }),
      });
    }
    const handler =
      method === "GET"
        ? OWUI_GET
        : method === "POST"
          ? OWUI_POST
          : method === "DELETE"
            ? OWUI_DELETE
            : null;
    if (!handler) return new Response("method not allowed", { status: 405 });
    return handler(req, { params });
  }
  const params = Promise.resolve({ slug: route.slug });
  if (route.leaf === "openapi") return SLUG_OPENAPI(req, { params });
  if (route.leaf === "tool") {
    return SLUG_TOOL(req, {
      params: Promise.resolve({ slug: route.slug, toolName: route.toolName }),
    });
  }
  const handler =
    method === "GET" ? GET : method === "POST" ? POST : method === "DELETE" ? DELETE : null;
  if (!handler) return new Response("method not allowed", { status: 405 });
  return handler(req, { params });
}

export async function startMcpRouteServer(): Promise<McpRouteServer> {
  const server: Server = createServer((req, res) => {
    void (async () => {
      try {
        const method = req.method ?? "GET";
        const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
        const route = parseRoute(url.pathname);
        if (!route) {
          res.statusCode = 404;
          res.end("not found");
          return;
        }

        if (method === "OPTIONS") {
          await writeWebResponse(OPTIONS(), res);
          return;
        }
        const body = await readBody(req);
        const webReq = toWebRequest(req, body);
        await writeWebResponse(await dispatch(route, method, webReq), res);
      } catch (err) {
        res.statusCode = 500;
        res.end(err instanceof Error ? err.message : String(err));
      }
    })();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    port,
    endpoint: (slug: string) => `http://127.0.0.1:${port}/mcp/${slug}`,
    runtimeEndpoint: (channelRef: string) => `http://127.0.0.1:${port}/mcp/runtime/${channelRef}`,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  };
}
