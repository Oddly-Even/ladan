/**
 * Dataset rendering for harvested DCAT entities, focused on API metadata:
 * dcterms:conformsTo (OpenAPI docs), dcat:accessService → dcat:DataService
 * resolution, and standalone dcat:DataService entities. Fixtures are modeled
 * on real dataportal.se exports (Sundsvall's Sopschema, Bolagsverket's
 * dokument-API).
 */
import { describe, expect, test } from "vitest";

import { parseRdf } from "@/lib/dcat/rdf/parse";
import { partition, type Entity } from "@/lib/dcat/rdf/partition";
import { renderDatasetPage } from "@/lib/dcat/consumer/render";
import { NS } from "@/lib/dcat/rdf/namespaces";

const PREFIXES = `@prefix dcat: <http://www.w3.org/ns/dcat#> .
@prefix dct: <http://purl.org/dc/terms/> .
@prefix foaf: <http://xmlns.com/foaf/0.1/> .
`;

async function entitiesOf(turtle: string): Promise<Entity[]> {
  const quads = await parseRdf(PREFIXES + turtle, "turtle", "https://example.test/doc");
  return partition(quads);
}

function resolverFor(entities: Entity[]) {
  const byIri = new Map(entities.map((e) => [e.uri, e]));
  return (iri: string) => byIri.get(iri)?.quads ?? null;
}

describe("dcat dataset rendering: API metadata", () => {
  test("captures conformsTo and accessURL on a service distribution (Sundsvall shape)", async () => {
    const entities = await entitiesOf(`
<https://api.example.test/garbage#dataset> a dcat:Dataset ;
  dct:title "Sopschema"@sv ;
  dct:conformsTo <https://api.example.test/garbage/api-docs> ;
  dcat:distribution <https://api.example.test/garbage/dist> .
<https://api.example.test/garbage/dist> a dcat:Distribution ;
  dct:title "Sopschema JSON API"@sv ;
  dct:format "application/json" ;
  dct:conformsTo <https://api.example.test/garbage/api-docs> ;
  dcat:accessURL <https://api.example.test/garbage/schedules> .
`);
    const dataset = entities.find((e) => e.types.includes(NS.dcat + "Dataset"))!;
    const { page, distributions } = renderDatasetPage(dataset, resolverFor(entities));

    expect(distributions[0]!.accessUrl).toBe("https://api.example.test/garbage/schedules");
    expect(distributions[0]!.conformsTo).toEqual(["https://api.example.test/garbage/api-docs"]);
    const meta = page.metadata as { conformsTo: string[] };
    expect(meta.conformsTo).toEqual(["https://api.example.test/garbage/api-docs"]);
    expect(page.rawText).toContain("API-dokumentation: https://api.example.test/garbage/api-docs");
    expect(page.rawText).toContain("https://api.example.test/garbage/schedules");
  });

  test("resolves dcat:accessService into endpoint URL and description", async () => {
    const entities = await entitiesOf(`
<https://example.test/ds> a dcat:Dataset ;
  dct:title "API-dataset"@sv ;
  dcat:distribution <https://example.test/dist> .
<https://example.test/dist> a dcat:Distribution ;
  dcat:accessService <https://example.test/service> .
<https://example.test/service> a dcat:DataService ;
  dcat:endpointURL <https://api.example.test/v1> ;
  dcat:endpointDescription <https://api.example.test/openapi.json> .
`);
    const dataset = entities.find((e) => e.types.includes(NS.dcat + "Dataset"))!;
    const { page, distributions } = renderDatasetPage(dataset, resolverFor(entities));

    expect(distributions[0]!.endpointUrl).toBe("https://api.example.test/v1");
    expect(distributions[0]!.endpointDescription).toBe("https://api.example.test/openapi.json");
    expect(page.rawText).toContain("https://api.example.test/v1");
    expect(page.rawText).toContain("API-dokumentation: https://api.example.test/openapi.json");
  });

  test("renders a standalone dcat:DataService with endpoint fields (Bolagsverket shape)", async () => {
    const entities = await entitiesOf(`
<https://example.test/service> a dcat:DataService ;
  dct:title "Dokument-API"@sv ;
  dct:description "Hämta dokument"@sv ;
  dct:publisher <https://example.test/org> ;
  dcat:endpointURL <https://gw.example.test/dokument/v1> ;
  dcat:endpointDescription <https://portal.example.test/apis> .
<https://example.test/org> a foaf:Agent ;
  foaf:name "Bolagsverket" .
`);
    const service = entities.find((e) => e.types.includes(NS.dcat + "DataService"))!;
    const { page, distributions } = renderDatasetPage(service, resolverFor(entities));

    expect(distributions).toEqual([]);
    expect(page.title).toBe("Dokument-API");
    const meta = page.metadata as {
      endpointUrl: string | null;
      endpointDescription: string | null;
    };
    expect(meta.endpointUrl).toBe("https://gw.example.test/dokument/v1");
    expect(meta.endpointDescription).toBe("https://portal.example.test/apis");
    expect(page.rawText).toContain("API: https://gw.example.test/dokument/v1");
    expect(page.rawText).toContain("API-dokumentation: https://portal.example.test/apis");
    expect(page.rawText).toContain("Utgivare: Bolagsverket");
  });
});
