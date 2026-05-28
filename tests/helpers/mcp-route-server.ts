/**
 * Serves the real MCP route handler (`src/app/mcp/[slug]/route.ts`) on a
 * loopback socket so out-of-process MCP clients — notably the MCP Inspector
 * CLI — can drive it over actual streamable HTTP. The route handlers are
 * Web-standard `(Request) => Response` functions; this bridges Node's
 * `http` server to that contract.
 *
 * The handler keeps a process-local session map, so the bridge runs in the
 * same process as the test: sessions opened by the Inspector's `initialize`
 * are reused for the follow-up `tools/list` / `tools/call` within the same
 * Inspector invocation.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { DELETE, GET, OPTIONS, POST } from "@/app/mcp/[slug]/route";

export type McpRouteServer = {
  /** Base origin, e.g. `http://127.0.0.1:54321`. */
  url: string;
  port: number;
  /** Full endpoint for a given server slug. */
  endpoint: (slug: string) => string;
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

export async function startMcpRouteServer(): Promise<McpRouteServer> {
  const server: Server = createServer((req, res) => {
    void (async () => {
      try {
        const method = req.method ?? "GET";
        const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
        const match = /^\/mcp\/([^/?]+)/.exec(url.pathname);
        if (!match) {
          res.statusCode = 404;
          res.end("not found");
          return;
        }
        const slug = decodeURIComponent(match[1]!);

        if (method === "OPTIONS") {
          await writeWebResponse(OPTIONS(), res);
          return;
        }
        const handler =
          method === "GET" ? GET : method === "POST" ? POST : method === "DELETE" ? DELETE : null;
        if (!handler) {
          res.statusCode = 405;
          res.end("method not allowed");
          return;
        }
        const body = await readBody(req);
        const webReq = toWebRequest(req, body);
        const webRes = await handler(webReq, { params: Promise.resolve({ slug }) });
        await writeWebResponse(webRes, res);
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
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  };
}
