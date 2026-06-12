/**
 * Serves the real `/dcat/{slug}/…` route handlers on a loopback socket so the
 * DCAT consumer (which fetches over HTTP) can round-trip against the producer
 * in one process. Same bridging approach as `mcp-route-server.ts`.
 */
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { GET as catalogGet } from "@/app/dcat/[slug]/catalog/route";
import { GET as feedGet } from "@/app/dcat/[slug]/feed/route";
import { GET as feedPageGet } from "@/app/dcat/[slug]/feed/page/[n]/route";
import { GET as filesGet } from "@/app/dcat/[slug]/files/[...path]/route";

export type DcatRouteServer = {
  url: string;
  close: () => Promise<void>;
};

function toWebRequest(req: IncomingMessage): Request {
  const host = req.headers.host ?? "127.0.0.1";
  const url = new URL(req.url ?? "/", `http://${host}`);
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) for (const v of value) headers.append(key, v);
    else if (value !== undefined) headers.set(key, value);
  }
  return new Request(url, { method: req.method, headers });
}

export async function startDcatRouteServer(): Promise<DcatRouteServer> {
  const server: Server = createServer((req, res) => {
    void (async () => {
      try {
        const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
        const segments = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
        // /dcat/{slug}/(catalog | feed | feed/page/{n} | files/{...path})
        const [root, slug, surface, ...rest] = segments;
        const webReq = toWebRequest(req);
        let webRes: Response;
        if (root !== "dcat" || !slug || !surface) {
          webRes = Response.json({ error: "not_found" }, { status: 404 });
        } else if (surface === "catalog") {
          webRes = await catalogGet(webReq, { params: Promise.resolve({ slug }) });
        } else if (surface === "feed" && rest.length === 0) {
          webRes = await feedGet(webReq, { params: Promise.resolve({ slug }) });
        } else if (surface === "feed" && rest[0] === "page" && rest[1]) {
          webRes = await feedPageGet(webReq, { params: Promise.resolve({ slug, n: rest[1] }) });
        } else if (surface === "files" && rest.length > 0) {
          webRes = await filesGet(webReq, { params: Promise.resolve({ slug, path: rest }) });
        } else {
          webRes = Response.json({ error: "not_found" }, { status: 404 });
        }
        res.statusCode = webRes.status;
        webRes.headers.forEach((value, key) => res.setHeader(key, value));
        const body = Buffer.from(await webRes.arrayBuffer());
        res.end(body);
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
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  };
}
