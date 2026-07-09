/**
 * OpenWebUI "pull" file ingest — the authenticated outbound fetch path.
 *
 * The native bridge tool (pull mode) hands the model OpenWebUI's
 * `/api/v1/files/{id}/content` URL; Ladan's `ingest_urls` then fetches the
 * original bytes itself. These tests cover the two new server-side pieces that
 * make that safe:
 *
 *   1. `findConnectionSecretForUrl` — resolves the stored OpenWebUI connection
 *      (decrypted bearer) by exact host match, so the credential is attached
 *      only for known upstreams and never crosses the model.
 *   2. `fetchFileFromUrl({ headers })` — forwards the bearer to the addressed
 *      host, but DROPS it on a cross-origin redirect (e.g. a 302 to presigned
 *      object storage), per the threat-model note in url-ingest.ts.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createConnection, findConnectionSecretForUrl } from "@/lib/openwebui/connection";
import { fetchFileFromUrl, UrlIngestError } from "@/lib/files/url-ingest";

const servers: Server[] = [];

// The connection is one-per-deployment — clear whatever an earlier file on
// this worker's database left behind, instead of assuming a fresh DB.
beforeEach(async () => {
  await db.execute(sql`TRUNCATE openwebui_connection RESTART IDENTITY CASCADE`);
});

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve()))),
  );
});

type Handler = (req: { url: string; auth: string | null }, res: ServerRes) => void;
type ServerRes = {
  writeHead: (status: number, headers?: Record<string, string>) => ServerRes;
  end: (body?: string | Buffer) => void;
};

/** Start a loopback HTTP server; returns its `http://127.0.0.1:<port>` base URL. */
async function start(handler: Handler): Promise<string> {
  const server = createServer((req, res) => {
    handler(
      { url: req.url ?? "/", auth: req.headers.authorization ?? null },
      res as unknown as ServerRes,
    );
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return `http://127.0.0.1:${port}`;
}

describe("OpenWebUI pull ingest", () => {
  it("findConnectionSecretForUrl: matches a stored connection by host, returns the decrypted token", async () => {
    const base = "http://open-webui.test:8080";
    await createConnection({ label: "owui", baseUrl: base, adminToken: "sk-secret-123" });

    const hit = await findConnectionSecretForUrl(`${base}/api/v1/files/abc/content`);
    expect(hit).not.toBeNull();
    expect(hit!.token).toBe("sk-secret-123");

    // Different host (and a different port on the same host) must not match.
    expect(await findConnectionSecretForUrl("http://elsewhere.test:8080/x")).toBeNull();
    expect(await findConnectionSecretForUrl("http://open-webui.test:9999/x")).toBeNull();
    expect(await findConnectionSecretForUrl("not-a-url")).toBeNull();
  });

  it("fetchFileFromUrl: forwards the auth header to the addressed host", async () => {
    let seenAuth: string | null = null;
    const base = await start((req, res) => {
      seenAuth = req.auth;
      if (req.auth !== "Bearer tok-1") {
        res.writeHead(401).end("unauthorized");
        return;
      }
      const body = Buffer.from("pulled original content\n", "utf8");
      res
        .writeHead(200, {
          "Content-Type": "text/plain",
          "Content-Length": String(body.length),
        })
        .end(body);
    });

    const fetched = await fetchFileFromUrl(`${base}/api/v1/files/abc/content`, {
      headers: { authorization: "Bearer tok-1" },
    });
    expect(seenAuth).toBe("Bearer tok-1");
    expect(fetched.bytes.toString("utf8")).toBe("pulled original content\n");
    expect(fetched.mimeType).toBe("text/plain");
  });

  it("fetchFileFromUrl: surfaces upstream 401 when the auth header is missing", async () => {
    const base = await start((req, res) => {
      if (req.auth !== "Bearer tok-1") {
        res.writeHead(401).end("unauthorized");
        return;
      }
      res.writeHead(200, { "Content-Type": "text/plain" }).end("ok");
    });

    await expect(fetchFileFromUrl(`${base}/api/v1/files/abc/content`)).rejects.toBeInstanceOf(
      UrlIngestError,
    );
  });

  it("fetchFileFromUrl: DROPS the auth header on a cross-origin redirect", async () => {
    // The blob host (different port ⇒ different host) records whether it ever
    // saw the bearer. A presigned redirect target must not.
    let blobSawAuth: string | null = "<unset>";
    const blobBase = await start((req, res) => {
      blobSawAuth = req.auth;
      const body = Buffer.from("redirected bytes\n", "utf8");
      res
        .writeHead(200, {
          "Content-Type": "text/plain",
          "Content-Length": String(body.length),
        })
        .end(body);
    });

    const contentBase = await start((req, res) => {
      // Only the content endpoint is authenticated; it 302s to the blob host.
      res.writeHead(302, { Location: `${blobBase}/blob` }).end();
    });

    const fetched = await fetchFileFromUrl(`${contentBase}/api/v1/files/abc/content`, {
      headers: { authorization: "Bearer tok-secret" },
    });
    expect(fetched.bytes.toString("utf8")).toBe("redirected bytes\n");
    // The whole point: the bearer never reached the redirect target.
    expect(blobSawAuth).toBeNull();
  });
});
