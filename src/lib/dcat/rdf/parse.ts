import { Parser as N3Parser, type Quad } from "n3";
import { RdfXmlParser } from "rdfxml-streaming-parser";

export type RdfFormat = "rdfxml" | "turtle" | "ntriples" | "trig";

export function detectFormat(opts: {
  contentType?: string;
  path?: string;
  content?: string;
}): RdfFormat {
  const ct = opts.contentType?.split(";")[0]?.trim().toLowerCase();
  if (ct === "application/rdf+xml" || ct === "application/xml" || ct === "text/xml")
    return "rdfxml";
  if (ct === "text/turtle" || ct === "application/x-turtle") return "turtle";
  if (ct === "application/trig") return "trig";
  if (ct === "application/n-triples") return "ntriples";
  const p = opts.path?.toLowerCase() ?? "";
  if (p.endsWith(".rdf") || p.endsWith(".xml")) return "rdfxml";
  if (p.endsWith(".ttl")) return "turtle";
  if (p.endsWith(".trig")) return "trig";
  if (p.endsWith(".nt")) return "ntriples";
  if (opts.content && /^\s*(<\?xml|<rdf:RDF)/.test(opts.content)) return "rdfxml";
  return "turtle"; // turtle parser also handles n-triples
}

export async function parseRdf(
  content: string,
  format: RdfFormat,
  baseIRI?: string,
): Promise<Quad[]> {
  if (format === "rdfxml") {
    return new Promise((resolve, reject) => {
      const quads: Quad[] = [];
      const parser = new RdfXmlParser({ baseIRI });
      parser.on("data", (q: Quad) => quads.push(q));
      parser.on("error", reject);
      parser.on("end", () => resolve(quads));
      parser.write(content);
      parser.end();
    });
  }
  const n3Format = format === "ntriples" ? "N-Triples" : format === "trig" ? "TriG" : "Turtle";
  const parser = new N3Parser({ baseIRI, format: n3Format });
  return parser.parse(content);
}

/** Load RDF from a URL. Returns quads + HTTP caching metadata.
 * None of the implemented specs define authentication (LDES 1.0.0 explicitly
 * leaves it to standard HTTP), so `opts.headers` lets callers pass e.g. an
 * Authorization: Bearer header. */
export async function loadRdf(
  url: string,
  opts: {
    etag?: string | null;
    lastModified?: string | null;
    headers?: Record<string, string>;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<{
  quads: Quad[];
  notModified: boolean;
  etag: string | null;
  lastModified: string | null;
}> {
  const doFetch = opts.fetchImpl ?? fetch;
  const headers: Record<string, string> = {
    accept: "application/rdf+xml, text/turtle;q=0.9, application/trig;q=0.9",
    ...opts.headers,
  };
  if (opts.etag) headers["if-none-match"] = opts.etag;
  if (opts.lastModified) headers["if-modified-since"] = opts.lastModified;
  const res = await doFetch(url, { headers, redirect: "follow" });
  if (res.status === 304)
    return {
      quads: [],
      notModified: true,
      etag: opts.etag ?? null,
      lastModified: opts.lastModified ?? null,
    };
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  const content = await res.text();
  const format = detectFormat({
    contentType: res.headers.get("content-type") ?? undefined,
    path: url,
    content,
  });
  const quads = await parseRdf(content, format, url);
  return {
    quads,
    notModified: false,
    etag: res.headers.get("etag"),
    lastModified: res.headers.get("last-modified"),
  };
}
