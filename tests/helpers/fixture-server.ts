/**
 * Spawns a localhost HTTP server returning fixture HTML so tests can drive
 * Crawlee against a known input without hitting the real network. The
 * returned `url` is what callers feed into `CrawlSource.url`.
 */
import { createServer, type Server } from "node:http";
import { AddressInfo } from "node:net";

export type Fixture = {
  /** Path relative to the server root, e.g. "/page-a". */
  path: string;
  title: string;
  bodyHtml: string;
};

export type FixtureServerOptions = {
  /** Paths to include in `/sitemap.xml`. Resolved against the server URL. */
  sitemapPaths?: string[];
  /** Additional sitemap URL to advertise in robots.txt (otherwise just the default `/sitemap.xml`). */
  advertiseSitemap?: boolean;
};

export type FixtureServer = {
  url: string;
  port: number;
  close: () => Promise<void>;
};

export async function startFixtureServer(
  fixtures: Fixture[],
  options: FixtureServerOptions = {},
): Promise<FixtureServer> {
  const map = new Map<string, Fixture>();
  for (const f of fixtures) map.set(f.path, f);

  const advertiseSitemap = options.advertiseSitemap ?? false;
  const sitemapPaths = options.sitemapPaths ?? [];

  const server: Server = createServer((req, res) => {
    const path = req.url ?? "/";

    if (path === "/robots.txt") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      let body = "User-agent: *\nAllow: /\n";
      if (advertiseSitemap) {
        const port = (server.address() as AddressInfo).port;
        body += `Sitemap: http://127.0.0.1:${port}/sitemap.xml\n`;
      }
      res.end(body);
      return;
    }

    if (path === "/sitemap.xml") {
      const port = (server.address() as AddressInfo).port;
      const origin = `http://127.0.0.1:${port}`;
      const urls = sitemapPaths.length > 0 ? sitemapPaths : Array.from(map.keys());
      const xml =
        '<?xml version="1.0" encoding="UTF-8"?>\n' +
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
        urls.map((p) => `  <url><loc>${origin}${p}</loc></url>`).join("\n") +
        "\n</urlset>";
      res.writeHead(200, { "Content-Type": "application/xml" });
      res.end(xml);
      return;
    }

    const f = map.get(path);
    if (!f) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("not found");
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(
      `<!doctype html><html><head><title>${f.title}</title></head><body>${f.bodyHtml}</body></html>`,
    );
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    close: () =>
      new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}
