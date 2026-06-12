/**
 * Render one harvested dcat:Dataset entity as a kravla `CrawlPage` so the
 * standard ingest pipeline (hash → chunk → embed → persist) applies
 * unchanged. The markdown body is DETERMINISTIC over the entity's canonical
 * content — sorted quads in, identical text out — which makes
 * `source_document.contentHash` the per-entity diff: an unchanged dataset
 * short-circuits exactly like a 304'd page.
 */
import type { CrawlPage } from "@oddly-even/kravla";
import type { Quad } from "n3";
import { NS } from "../rdf/namespaces";
import { hashQuads, toNTriples } from "../rdf/hash";
import type { Entity } from "../rdf/partition";
import { mediaTypeFromFormat } from "../media-types";
import { DCAT_PROVIDER, type DcatDatasetMetadata, type DcatDistributionMeta } from "./types";

function objectValues(quads: Quad[], subject: string, predicate: string): string[] {
  return quads
    .filter((q) => q.subject.value === subject && q.predicate.value === predicate)
    .map((q) => q.object.value);
}

/** Pick one literal: Swedish first, then untagged, then anything. */
function pickLiteral(quads: Quad[], subject: string, predicate: string): string | null {
  const literals = quads.filter(
    (q) =>
      q.subject.value === subject &&
      q.predicate.value === predicate &&
      q.object.termType === "Literal",
  );
  const byLang = (lang: string) =>
    literals.find((q) =>
      (q.object as { language?: string }).language?.toLowerCase().startsWith(lang),
    );
  return (
    (
      byLang("sv") ??
      literals.find((q) => !(q.object as { language?: string }).language) ??
      literals[0]
    )?.object.value ?? null
  );
}

/** Resolve an entity by IRI from the snapshot, or from quads embedded in the dataset's closure. */
export type EntityResolver = (iri: string) => Quad[] | null;

function distributionMeta(
  iri: string,
  quads: Quad[],
  resolve: EntityResolver,
): DcatDistributionMeta {
  const formatValues = [
    ...objectValues(quads, iri, NS.dcat + "mediaType"),
    ...objectValues(quads, iri, NS.dcterms + "format"),
  ];
  let mediaType: string | null = null;
  for (const v of formatValues) {
    mediaType = mediaTypeFromFormat(v);
    if (mediaType) break;
  }
  const byteSizeRaw = objectValues(quads, iri, NS.dcat + "byteSize")[0];
  const byteSize = byteSizeRaw ? Number.parseInt(byteSizeRaw, 10) : Number.NaN;

  // API distributions: dcat:accessService points at a dcat:DataService whose
  // endpointURL is the API root and endpointDescription its documentation.
  let endpointUrl: string | null = null;
  let endpointDescription: string | null = null;
  const serviceIri = objectValues(quads, iri, NS.dcat + "accessService")[0];
  if (serviceIri) {
    const serviceQuads = resolve(serviceIri) ?? quads;
    endpointUrl = objectValues(serviceQuads, serviceIri, NS.dcat + "endpointURL")[0] ?? null;
    endpointDescription =
      objectValues(serviceQuads, serviceIri, NS.dcat + "endpointDescription")[0] ?? null;
  }

  return {
    iri,
    downloadUrl: objectValues(quads, iri, NS.dcat + "downloadURL")[0] ?? null,
    accessUrl: objectValues(quads, iri, NS.dcat + "accessURL")[0] ?? null,
    mediaType,
    title: pickLiteral(quads, iri, NS.dcterms + "title"),
    byteSize: Number.isFinite(byteSize) ? byteSize : null,
    conformsTo: objectValues(quads, iri, NS.dcterms + "conformsTo").sort(),
    endpointUrl,
    endpointDescription,
  };
}

export type RenderedDataset = {
  page: CrawlPage;
  distributions: DcatDistributionMeta[];
};

export function renderDatasetPage(entity: Entity, resolve: EntityResolver): RenderedDataset {
  const uri = entity.uri;
  const q = entity.quads;
  const title = pickLiteral(q, uri, NS.dcterms + "title") ?? uri;
  const description = pickLiteral(q, uri, NS.dcterms + "description");
  const keywords = q
    .filter(
      (x) =>
        x.subject.value === uri &&
        x.predicate.value === NS.dcat + "keyword" &&
        x.object.termType === "Literal",
    )
    .map((x) => x.object.value)
    .sort();
  const themes = objectValues(q, uri, NS.dcat + "theme").sort();
  const landingPage = objectValues(q, uri, NS.dcat + "landingPage")[0] ?? null;
  const issued = pickLiteral(q, uri, NS.dcterms + "issued");
  const modified = pickLiteral(q, uri, NS.dcterms + "modified");
  const conformsTo = objectValues(q, uri, NS.dcterms + "conformsTo").sort();
  // Set when the entity is itself a dcat:DataService.
  const endpointUrl = objectValues(q, uri, NS.dcat + "endpointURL")[0] ?? null;
  const endpointDescription = objectValues(q, uri, NS.dcat + "endpointDescription")[0] ?? null;

  const publisherIri = objectValues(q, uri, NS.dcterms + "publisher")[0] ?? null;
  let publisherName: string | null = null;
  if (publisherIri) {
    const pubQuads = resolve(publisherIri) ?? q;
    publisherName = pickLiteral(pubQuads, publisherIri, NS.foaf + "name");
  }

  const distributions = objectValues(q, uri, NS.dcat + "distribution")
    .sort()
    .map((distIri) => {
      // SE forbids blank-node distributions, but be tolerant: a blank node's
      // quads ride in the dataset's own closure; named ones resolve from the
      // snapshot (or the feed payload, which embeds them).
      const distQuads = resolve(distIri) ?? q;
      return distributionMeta(distIri, distQuads, resolve);
    });

  const entityHash = hashQuads(q);
  const lines: string[] = [`# ${title}`];
  if (description) lines.push("", description);
  if (publisherName) lines.push("", `Utgivare: ${publisherName}`);
  if (keywords.length > 0) lines.push("", `Nyckelord: ${keywords.join(", ")}`);
  if (themes.length > 0) lines.push("", `Teman: ${themes.join(", ")}`);
  if (endpointUrl) lines.push("", `API: ${endpointUrl}`);
  const apiDocs = [
    ...new Set([...(endpointDescription ? [endpointDescription] : []), ...conformsTo]),
  ];
  if (apiDocs.length > 0) lines.push("", `API-dokumentation: ${apiDocs.join(", ")}`);
  if (distributions.length > 0) {
    lines.push("", "## Distributioner", "");
    for (const d of distributions) {
      const label = d.title ?? d.downloadUrl ?? d.iri;
      const distDocs = [
        ...new Set([...(d.endpointDescription ? [d.endpointDescription] : []), ...d.conformsTo]),
      ];
      const parts = [
        label,
        d.mediaType ?? undefined,
        d.downloadUrl ?? d.accessUrl ?? d.endpointUrl ?? undefined,
        distDocs.length > 0 ? `API-dokumentation: ${distDocs.join(", ")}` : undefined,
      ].filter(Boolean);
      lines.push(`- ${parts.join(" — ")}`);
    }
  }

  const toIso = (v: string | null): string | null => {
    if (!v) return null;
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  };
  const publishedAt = toIso(issued);
  const modifiedAt = toIso(modified);

  const metadata: DcatDatasetMetadata = {
    provider: DCAT_PROVIDER,
    entityIri: uri,
    entityHash,
    types: [...entity.types].sort(),
    landingPage,
    publisher: publisherName,
    keywords,
    themes,
    conformsTo,
    endpointUrl,
    endpointDescription,
    distributions,
    entityNt: toNTriples(q),
  };

  const page: CrawlPage = {
    url: uri,
    title,
    rawText: lines.join("\n"),
    etag: null,
    lastModified: null,
    publishedAt,
    modifiedAt,
    dateSources:
      publishedAt || modifiedAt
        ? {
            ...(publishedAt ? { publishedAt: "dcterms" as const } : {}),
            ...(modifiedAt ? { modifiedAt: "dcterms" as const } : {}),
          }
        : null,
    fetchedAt: new Date().toISOString(),
    fileLinks: distributions
      .filter((d) => d.downloadUrl && d.mediaType)
      .map((d) => ({
        url: d.downloadUrl!,
        anchorText: d.title ?? title,
        mimeType: d.mediaType!,
      })),
    metadata: metadata as unknown as Record<string, unknown>,
    // Short per-field views for recall on short queries (open_eplatform trick).
    extraChunks: keywords.length > 0 ? [`${title}: ${keywords.join(", ")}`] : [title],
  };
  return { page, distributions };
}
