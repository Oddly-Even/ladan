export const NS = {
  rdf: "http://www.w3.org/1999/02/22-rdf-syntax-ns#",
  dcat: "http://www.w3.org/ns/dcat#",
  dcterms: "http://purl.org/dc/terms/",
  foaf: "http://xmlns.com/foaf/0.1/",
  vcard: "http://www.w3.org/2006/vcard/ns#",
  adms: "http://www.w3.org/ns/adms#",
  dcatap: "http://data.europa.eu/r5r/",
  owl: "http://www.w3.org/2002/07/owl#",
  prov: "http://www.w3.org/ns/prov#",
  schema: "http://schema.org/",
  spdx: "http://spdx.org/rdf/terms#",
  xsd: "http://www.w3.org/2001/XMLSchema#",
  skos: "http://www.w3.org/2004/02/skos/core#",
  org: "http://www.w3.org/ns/org#",
  odrl: "http://www.w3.org/ns/odrl/2/",
  time: "http://www.w3.org/2006/time#",
  ldes: "https://w3id.org/ldes#",
  tree: "https://w3id.org/tree#",
  as: "https://www.w3.org/ns/activitystreams#",
} as const;

/** Expand a CURIE like "dcat:Dataset" to a full IRI. */
export function iri(curie: string): string {
  const i = curie.indexOf(":");
  const prefix = curie.slice(0, i) as keyof typeof NS;
  const ns = NS[prefix];
  if (!ns) throw new Error(`Unknown prefix: ${prefix}`);
  return ns + curie.slice(i + 1);
}

/** Compact a full IRI to a CURIE if a known namespace matches, else return as-is. */
export function curie(fullIri: string): string {
  for (const [p, ns] of Object.entries(NS)) {
    if (fullIri.startsWith(ns)) return `${p}:${fullIri.slice(ns.length)}`;
  }
  return fullIri;
}

export const RDF_TYPE = NS.rdf + "type";
export const CC0 = "http://creativecommons.org/publicdomain/zero/1.0/";
