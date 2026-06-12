/**
 * DCAT-AP-SE catalog snapshot for one endpoint. This URL is what an operator
 * registers as skördningskälla at admin.dataportal.se — their harvester
 * requires RDF/XML and sends no credentials, so portal-facing endpoints must
 * use authMode 'none'. `Accept: text/turtle` (or `?format=turtle`) serves
 * Turtle for humans and round-trip consumers.
 */
import { createHash } from "node:crypto";
import { Writer } from "n3";
import { buildCatalogQuads } from "@/lib/dcat/catalog";
import { notModified, resolveDcatRequest } from "@/lib/dcat/http";
import { NS } from "@/lib/dcat/rdf/namespaces";
import { toRdfXml } from "@/lib/dcat/rdf/rdfxml-writer";

export const dynamic = "force-dynamic";

type Params = Promise<{ slug: string }>;

function wantsTurtle(request: Request): boolean {
  const url = new URL(request.url);
  if (url.searchParams.get("format") === "turtle") return true;
  const accept = request.headers.get("accept") ?? "";
  return accept.includes("text/turtle") && !accept.includes("application/rdf+xml");
}

export async function GET(request: Request, routeCtx: { params: Params }) {
  const { slug } = await routeCtx.params;
  const resolution = await resolveDcatRequest(slug, request);
  if (!resolution.ok) return resolution.response;
  const { filesProvider, params, ctx } = resolution.dcat;

  const files = await filesProvider.list(params);
  const quads = buildCatalogQuads(files, ctx);

  let body: string;
  let contentType: string;
  if (wantsTurtle(request)) {
    const writer = new Writer({
      format: "Turtle",
      prefixes: { dcat: NS.dcat, dcterms: NS.dcterms, foaf: NS.foaf, xsd: NS.xsd },
    });
    writer.addQuads(quads);
    body = "";
    writer.end((e, r) => {
      if (e) throw e;
      body = r;
    });
    contentType = "text/turtle; charset=utf-8";
  } else {
    body = toRdfXml(quads);
    contentType = "application/rdf+xml; charset=utf-8";
  }

  const etag = `"catalog-${createHash("sha256").update(body).digest("hex").slice(0, 24)}"`;
  const newestModified = files.reduce<Date | null>(
    (max, f) => (f.modifiedAt && (!max || f.modifiedAt > max) ? f.modifiedAt : max),
    null,
  );
  const headers: Record<string, string> = {
    "Content-Type": contentType,
    ETag: etag,
    "Cache-Control": "public, max-age=60",
    ...(newestModified ? { "Last-Modified": newestModified.toUTCString() } : {}),
  };
  if (notModified(request, etag)) return new Response(null, { status: 304, headers });
  return new Response(body, { status: 200, headers });
}
