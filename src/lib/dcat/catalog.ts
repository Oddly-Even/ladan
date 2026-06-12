/**
 * Build the DCAT-AP-SE graph for an endpoint's files surface:
 * Catalog → DatasetSeries (one per `series.key`) → Dataset per file, each
 * with exactly one Distribution pointing at the download route.
 *
 * Kept to the SE-mandatory property set plus issued/modified — the catalog
 * route can serialize this as RDF/XML (dataportal.se) or Turtle, and the
 * feed reuses `datasetQuads` for member payloads so the two never drift.
 */
import { type Quad } from "n3";
import { namedNode, literal, quad } from "./rdf/hash";
import { NS, CC0 } from "./rdf/namespaces";
import { ianaMediaTypeIri, nalFileTypeIri } from "./media-types";
import {
  catalogIri,
  datasetIri,
  distributionIri,
  downloadUrl,
  publisherIri,
  seriesIri,
} from "./iris";
import type { DcatEndpointConfig } from "./endpoint-config";
import type { EndpointFile } from "./files/types";

export type CatalogContext = {
  /** `dcatRoot(baseUrl, slug)` — every IRI hangs off this. */
  root: string;
  /** PUBLIC_BASE_URL, used for foaf:homepage. */
  baseUrl: string;
  config: DcatEndpointConfig;
};

const A = namedNode(NS.rdf + "type");
const XSD_DT = namedNode(NS.xsd + "dateTime");

function dateTimeLiteral(d: Date) {
  return literal(d.toISOString(), XSD_DT);
}

export function catalogPublisherIri(ctx: CatalogContext): string {
  return ctx.config.publisher.iri ?? publisherIri(ctx.root);
}

/** Dataset + Distribution quads for one file. Shared by catalog and feed payloads. */
export function datasetQuads(file: EndpointFile, ctx: CatalogContext): Quad[] {
  const ds = namedNode(datasetIri(ctx.root, file.path));
  const dist = namedNode(distributionIri(ctx.root, file.path));
  const publisher = namedNode(catalogPublisherIri(ctx));
  const out: Quad[] = [
    quad(ds, A, namedNode(NS.dcat + "Dataset")),
    quad(ds, namedNode(NS.dcterms + "title"), literal(file.title, "sv")),
    quad(ds, namedNode(NS.dcterms + "description"), literal(file.description, "sv")),
    quad(ds, namedNode(NS.dcterms + "publisher"), publisher),
    quad(ds, namedNode(NS.dcat + "distribution"), dist),
    quad(dist, A, namedNode(NS.dcat + "Distribution")),
    quad(dist, namedNode(NS.dcat + "accessURL"), namedNode(downloadUrl(ctx.root, file.path))),
    quad(dist, namedNode(NS.dcat + "downloadURL"), namedNode(downloadUrl(ctx.root, file.path))),
    quad(dist, namedNode(NS.dcterms + "format"), namedNode(nalFileTypeIri(file.mediaType))),
    quad(dist, namedNode(NS.dcat + "mediaType"), namedNode(ianaMediaTypeIri(file.mediaType))),
  ];
  if (file.issuedAt)
    out.push(quad(ds, namedNode(NS.dcterms + "issued"), dateTimeLiteral(file.issuedAt)));
  if (file.modifiedAt)
    out.push(quad(ds, namedNode(NS.dcterms + "modified"), dateTimeLiteral(file.modifiedAt)));
  if (file.series)
    out.push(
      quad(ds, namedNode(NS.dcat + "inSeries"), namedNode(seriesIri(ctx.root, file.series.key))),
    );
  if (file.sizeBytes !== undefined)
    out.push(
      quad(
        dist,
        namedNode(NS.dcat + "byteSize"),
        literal(String(file.sizeBytes), namedNode(NS.xsd + "nonNegativeInteger")),
      ),
    );
  if (ctx.config.distributionLicense)
    out.push(
      quad(dist, namedNode(NS.dcterms + "license"), namedNode(ctx.config.distributionLicense)),
    );
  return out;
}

export function publisherQuads(ctx: CatalogContext): Quad[] {
  const pub = namedNode(catalogPublisherIri(ctx));
  return [
    quad(pub, A, namedNode(NS.foaf + "Agent")),
    quad(pub, namedNode(NS.foaf + "name"), literal(ctx.config.publisher.name)),
    quad(pub, namedNode(NS.dcterms + "type"), namedNode(ctx.config.publisher.type)),
  ];
}

export function buildCatalogQuads(files: EndpointFile[], ctx: CatalogContext): Quad[] {
  const cat = namedNode(catalogIri(ctx.root));
  const publisher = namedNode(catalogPublisherIri(ctx));
  const out: Quad[] = [
    quad(cat, A, namedNode(NS.dcat + "Catalog")),
    quad(cat, namedNode(NS.dcterms + "title"), literal(ctx.config.catalogTitle, "sv")),
    quad(cat, namedNode(NS.dcterms + "description"), literal(ctx.config.catalogDescription, "sv")),
    quad(cat, namedNode(NS.dcterms + "publisher"), publisher),
    quad(cat, namedNode(NS.dcterms + "license"), namedNode(CC0)),
    quad(cat, namedNode(NS.foaf + "homepage"), namedNode(ctx.baseUrl)),
    ...publisherQuads(ctx),
  ];

  const newestModified = files.reduce<Date | null>(
    (max, f) => (f.modifiedAt && (!max || f.modifiedAt > max) ? f.modifiedAt : max),
    null,
  );
  if (newestModified)
    out.push(quad(cat, namedNode(NS.dcterms + "modified"), dateTimeLiteral(newestModified)));

  const seriesSeen = new Map<string, NonNullable<EndpointFile["series"]>>();
  for (const file of files) {
    out.push(quad(cat, namedNode(NS.dcat + "dataset"), namedNode(datasetIri(ctx.root, file.path))));
    out.push(...datasetQuads(file, ctx));
    if (file.series && !seriesSeen.has(file.series.key))
      seriesSeen.set(file.series.key, file.series);
  }
  for (const [key, series] of seriesSeen) {
    const s = namedNode(seriesIri(ctx.root, key));
    out.push(
      quad(cat, namedNode(NS.dcat + "dataset"), s),
      quad(s, A, namedNode(NS.dcat + "DatasetSeries")),
      quad(s, namedNode(NS.dcterms + "title"), literal(series.title, "sv")),
      quad(s, namedNode(NS.dcterms + "description"), literal(series.description, "sv")),
      quad(s, namedNode(NS.dcterms + "publisher"), publisher),
    );
  }
  return out;
}
