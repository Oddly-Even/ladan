/**
 * Sitemap loader tests, fixture-server style. We're regression-testing
 * against the HTTP/2 bug that the old Crawlee-based loader silently
 * failed on — manifested as `parseSitemap` returning zero entries on
 * real Sitevision/EpiServer sites. The new loader uses native `fetch`
 * and bypasses that path entirely.
 *
 * Server pattern: one server per test, started in `beforeEach` with a
 * mutable `routes` map. Tests register routes via `setRoutes()`, which
 * lets the index XML reference the actual port the test is listening
 * on. (The earlier "start → close → restart" pattern picked a fresh
 * random port on the second listen, leaving the index XML pointing
 * at a dead port.)
 *
 * Coverage:
 *   - Flat urlset (EpiServer-style)
 *   - Sitemap index → sub-sitemap (Sitevision-style)
 *   - Gzipped sub-sitemap (`.xml.gz`)
 *   - No sitemap discovered (loader returns clean empty)
 *   - Partial failure: one sub 404s, the other succeeds
 *   - Hash stability across loads
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { gzipSync } from "node:zlib";
import { createServer, type Server } from "node:http";
import { loadSitemap } from "../sitemap";

type Route = {
  status: number;
  body: Buffer | string;
  contentType: string;
  headers?: Record<string, string>;
};

let server: Server | null = null;
let port = 0;
const routes = new Map<string, Route>();

function setRoutes(map: Record<string, Route>): void {
  routes.clear();
  for (const [path, route] of Object.entries(map)) routes.set(path, route);
}

const base = () => `http://127.0.0.1:${port}`;

beforeEach(async () => {
  routes.clear();
  await new Promise<void>((resolve) => {
    const s = createServer((req, res) => {
      const path = req.url ?? "/";
      const route = routes.get(path);
      if (!route) {
        res.statusCode = 404;
        res.end("not found");
        return;
      }
      res.statusCode = route.status;
      res.setHeader("content-type", route.contentType);
      for (const [k, v] of Object.entries(route.headers ?? {})) res.setHeader(k, v);
      res.end(route.body);
    });
    s.listen(0, "127.0.0.1", () => {
      server = s;
      const addr = s.address();
      if (!addr || typeof addr === "string") throw new Error("server not listening");
      port = addr.port;
      resolve();
    });
  });
});

afterEach(async () => {
  if (server) {
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = null;
  }
});

const urlsetXml = (
  urls: { loc: string; lastmod?: string }[],
) => `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `<url><loc>${u.loc}</loc>${u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : ""}</url>`).join("\n")}
</urlset>`;

const indexXml = (
  subs: { loc: string; lastmod?: string }[],
) => `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${subs.map((s) => `<sitemap><loc>${s.loc}</loc>${s.lastmod ? `<lastmod>${s.lastmod}</lastmod>` : ""}</sitemap>`).join("\n")}
</sitemapindex>`;

const xmlRoute = (body: string): Route => ({
  status: 200,
  contentType: "application/xml",
  body,
});

const redirectRoute = (location: string): Route => ({
  status: 301,
  contentType: "text/plain",
  body: "",
  headers: { location },
});

describe("loadSitemap", () => {
  it("parses a flat urlset with per-URL lastmod (EpiServer style)", async () => {
    setRoutes({
      "/sitemap.xml": xmlRoute(
        urlsetXml([
          { loc: "/a", lastmod: "2025-05-20T08:00:00Z" },
          { loc: "/b", lastmod: "2025-06-01T10:30:00Z" },
        ]),
      ),
    });
    const result = await loadSitemap(base());
    expect(result.entries).toHaveLength(2);
    expect(result.entries[0]?.lastmod?.toISOString()).toBe("2025-05-20T08:00:00.000Z");
    expect(result.errors).toEqual([]);
    expect(Object.keys(result.subStates)).toHaveLength(1);
    expect(result.hash.length).toBeGreaterThan(0);
  });

  it("recurses through a sitemap index → sub-sitemap (Sitevision style)", async () => {
    setRoutes({
      "/sitemap.xml": xmlRoute(
        indexXml([{ loc: `${base()}/sub.xml`, lastmod: "2025-05-25T00:00:00Z" }]),
      ),
      "/sub.xml": xmlRoute(
        urlsetXml([
          { loc: "/x", lastmod: "2025-05-20T00:00:00Z" },
          { loc: "/y", lastmod: "2025-05-21T00:00:00Z" },
        ]),
      ),
    });

    const result = await loadSitemap(base());
    expect(result.entries).toHaveLength(2);
    expect(result.errors).toEqual([]);
    const subKey = Object.keys(result.subStates)[0]!;
    expect(subKey).toContain("/sub.xml");
    expect(result.subStates[subKey]?.lastmod).toBe("2025-05-25T00:00:00Z");
    expect(result.subStates[subKey]?.urlCount).toBe(2);
  });

  it("decodes entity-encoded sub URLs in a sitemap index (Axiell Arena / Liferay)", async () => {
    // Liferay/Arena layout indices reference each sub-sitemap with a
    // query string entity-encoded in the XML: `?p_l_id=74&amp;layoutUuid=…`.
    // The loader must decode before fetching, or the server sees mangled
    // params and re-serves its root index → spurious "nested index".
    // The encoded loc below mixes named (&amp;), decimal (&#38;) and hex
    // (&#x26;) ampersands; all three must resolve to the one real path.
    const encodedSub = `${base()}/sitemap.xml?p_l_id=74&amp;layoutUuid=abc&#38;groupId=233841&#x26;privateLayout=false`;
    const decodedSub = "/sitemap.xml?p_l_id=74&layoutUuid=abc&groupId=233841&privateLayout=false";
    setRoutes({
      "/sitemap.xml": xmlRoute(indexXml([{ loc: encodedSub, lastmod: "2025-05-25T00:00:00Z" }])),
      [decodedSub]: xmlRoute(urlsetXml([{ loc: "/amsele", lastmod: "2025-05-20T00:00:00Z" }])),
    });

    const result = await loadSitemap(base());
    expect(result.entries.map((e) => e.url)).toEqual(["/amsele"]);
    expect(result.errors).toEqual([]);
    expect(Object.keys(result.subStates)).toEqual([`${base()}${decodedSub}`]);
  });

  it("dedupes when /sitemap.xml redirects to /wp-sitemap.xml (no double-count)", async () => {
    // No robots.txt → default HEAD probes discover both `/sitemap.xml`
    // (which 301s to `/wp-sitemap.xml`) and `/wp-sitemap.xml` directly.
    // Both resolve to the same index; entries must not be counted twice.
    setRoutes({
      "/sitemap.xml": redirectRoute(`${base()}/wp-sitemap.xml`),
      "/wp-sitemap.xml": xmlRoute(indexXml([{ loc: `${base()}/sub.xml` }])),
      "/sub.xml": xmlRoute(
        urlsetXml([
          { loc: "/x", lastmod: "2025-05-20T00:00:00Z" },
          { loc: "/y", lastmod: "2025-05-21T00:00:00Z" },
        ]),
      ),
    });

    const result = await loadSitemap(base());
    expect(result.discoveredLocations).toEqual([
      `${base()}/sitemap.xml`,
      `${base()}/wp-sitemap.xml`,
    ]);
    expect(result.entries.map((e) => e.url)).toEqual(["/x", "/y"]);
    expect(result.errors).toEqual([]);
    expect(Object.keys(result.subStates)).toEqual([`${base()}/sub.xml`]);
  });

  it("decompresses a gzipped sub-sitemap (.xml.gz)", async () => {
    const subXml = urlsetXml([
      { loc: "/g1", lastmod: "2025-04-01T00:00:00Z" },
      { loc: "/g2", lastmod: "2025-04-02T00:00:00Z" },
    ]);
    const gz = gzipSync(Buffer.from(subXml, "utf8"));
    setRoutes({
      "/sitemap.xml": xmlRoute(
        indexXml([{ loc: `${base()}/sub.xml.gz`, lastmod: "2025-04-05T00:00:00Z" }]),
      ),
      "/sub.xml.gz": { status: 200, contentType: "application/x-gzip", body: gz },
    });

    const result = await loadSitemap(base());
    expect(result.entries).toHaveLength(2);
    expect(result.entries.map((e) => e.url)).toEqual(["/g1", "/g2"]);
  });

  it("returns a clean empty result when no sitemap is discovered", async () => {
    setRoutes({
      "/": { status: 200, contentType: "text/html", body: "ok" },
    });
    const result = await loadSitemap(base());
    expect(result.entries).toEqual([]);
    // No sitemap discovered → no errors AND no entries. The "no silent
    // failure" guarantee applies when discovery finds a location and the
    // load fails — that's the next test.
    expect(result.errors).toEqual([]);
    expect(result.discoveredLocations).toEqual([]);
  });

  it("records a per-sub-sitemap error when one sub fails, keeps the others", async () => {
    setRoutes({
      "/sitemap.xml": xmlRoute(
        indexXml([
          { loc: `${base()}/sub-ok.xml`, lastmod: "2025-05-01T00:00:00Z" },
          { loc: `${base()}/sub-missing.xml`, lastmod: "2025-05-01T00:00:00Z" },
        ]),
      ),
      "/sub-ok.xml": xmlRoute(urlsetXml([{ loc: "/ok", lastmod: "2025-05-01T00:00:00Z" }])),
      // `/sub-missing.xml` deliberately not registered → 404
    });

    const result = await loadSitemap(base());
    expect(result.entries.map((e) => e.url)).toEqual(["/ok"]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]?.location).toContain("/sub-missing.xml");
    expect(result.errors[0]?.message).toMatch(/HTTP 404/);
  });

  it("hash is stable for the same entry set across loads", async () => {
    setRoutes({
      "/sitemap.xml": xmlRoute(
        urlsetXml([
          { loc: "/a", lastmod: "2025-01-01T00:00:00Z" },
          { loc: "/b", lastmod: "2025-01-02T00:00:00Z" },
        ]),
      ),
    });
    const r1 = await loadSitemap(base());
    const r2 = await loadSitemap(base());
    expect(r1.hash).toBe(r2.hash);
    expect(r1.hash).not.toBe("");
  });
});
