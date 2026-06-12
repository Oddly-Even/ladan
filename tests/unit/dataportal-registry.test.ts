/**
 * EntryStore registry client (dataportal.se search). The hashed Solr field
 * names are an EntryStore implementation detail — the expected values below
 * were captured from the live portal's own queries (2026-06), so a hash
 * mismatch means the client would silently filter on a nonexistent field.
 */
import { afterEach, describe, expect, test, vi } from "vitest";

import {
  buildSolrQuery,
  datasetMetadataUrl,
  escapeFreeText,
  fetchDatasetDetails,
  predicateField,
  resolveOrganisationNames,
  searchDatasets,
} from "@/lib/dcat/registry/client";
import { dataportalDetailUrl } from "@/lib/dcat/registry/types";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("predicateField", () => {
  test("matches the live portal's hashed field names", () => {
    expect(predicateField("http://purl.org/dc/terms/publisher")).toBe(
      "metadata.predicate.uri.9259d4c1",
    );
    expect(predicateField("http://purl.org/dc/terms/type", { related: true })).toBe(
      "related.metadata.predicate.uri.d14a9e5e",
    );
    expect(predicateField("http://www.w3.org/ns/dcat#theme")).toBe(
      "metadata.predicate.uri.0ce6b231",
    );
    expect(predicateField("http://purl.org/dc/terms/format", { object: "literal_s" })).toBe(
      "metadata.predicate.literal_s.b5d28d0a",
    );
    expect(predicateField("http://purl.org/dc/terms/license")).toBe(
      "metadata.predicate.uri.3494e2ce",
    );
    expect(predicateField("http://www.w3.org/ns/dcat#inSeries")).toBe(
      "metadata.predicate.uri.0f683595",
    );
  });
});

describe("buildSolrQuery", () => {
  test("combines type, text, and facet clauses", () => {
    const q = buildSolrQuery({
      freeText: "sopschema",
      resourceTypes: ["dataset"],
      publisherUris: ["http://dataportal.se/organisation/SE2120002411"],
      publisherTypeUris: ["http://purl.org/adms/publishertype/LocalAuthority"],
    });
    expect(q).toContain("public:true");
    expect(q).toContain("(rdfType:http\\://www.w3.org/ns/dcat#Dataset)");
    expect(q).toContain("title:sopschema*");
    expect(q).toContain(
      "(metadata.predicate.uri.9259d4c1:http\\://dataportal.se/organisation/SE2120002411)",
    );
    expect(q).toContain(
      "(related.metadata.predicate.uri.d14a9e5e:http\\://purl.org/adms/publishertype/LocalAuthority)",
    );
    expect(q).toContain("NOT(metadata.predicate.uri.0f683595:*)");
  });

  test("ORs multiple values within a facet", () => {
    const q = buildSolrQuery({
      publisherUris: [
        "http://dataportal.se/organisation/SE2120002411",
        "http://dataportal.se/organisation/SE2120002643",
      ],
      themeUris: [
        "http://publications.europa.eu/resource/authority/data-theme/ENVI",
        "http://publications.europa.eu/resource/authority/data-theme/ENER",
      ],
    });
    expect(q).toContain(
      "(metadata.predicate.uri.9259d4c1:http\\://dataportal.se/organisation/SE2120002411 OR metadata.predicate.uri.9259d4c1:http\\://dataportal.se/organisation/SE2120002643)",
    );
    expect(q).toContain(
      "(metadata.predicate.uri.0ce6b231:http\\://publications.europa.eu/resource/authority/data-theme/ENVI OR metadata.predicate.uri.0ce6b231:http\\://publications.europa.eu/resource/authority/data-theme/ENER)",
    );
  });

  test("builds the portal's checkbox and dropdown filter clauses", () => {
    const q = buildSolrQuery({
      accrualPeriodicityUris: ["http://publications.europa.eu/resource/authority/frequency/ANNUAL"],
      hvdCategoryUris: ["http://data.europa.eu/bna/c_dd313021"],
      accessRightsUris: [
        "http://publications.europa.eu/resource/authority/access-right/PUBLIC",
        "http://publications.europa.eu/resource/authority/access-right/RESTRICTED",
      ],
      nationalBasicData: true,
      conformsToSpec: true,
    });
    expect(q).toContain(
      "(metadata.predicate.uri.ede522fd:http\\://publications.europa.eu/resource/authority/frequency/ANNUAL)",
    );
    expect(q).toContain("(metadata.predicate.uri.a8c277a7:http\\://data.europa.eu/bna/c_dd313021)");
    // Open + protected combine into one OR'd accessRights clause.
    expect(q).toContain(
      "(metadata.predicate.uri.23fc4665:http\\://publications.europa.eu/resource/authority/access-right/PUBLIC OR metadata.predicate.uri.23fc4665:http\\://publications.europa.eu/resource/authority/access-right/RESTRICTED)",
    );
    expect(q).toContain(
      "(metadata.predicate.uri.256bd150:http\\://inspire.ec.europa.eu/metadata-codelist/TopicCategory/*)",
    );
    expect(q).toContain("(metadata.predicate.uri.957f77a7:*)");
  });

  test("inSeriesUri lists one series' members instead of collapsing them", () => {
    const q = buildSolrQuery({
      inSeriesUri: "https://konsumentverket.entryscape.net/store/1/resource/322",
    });
    expect(q).toContain(
      "(metadata.predicate.uri.0f683595:https\\://konsumentverket.entryscape.net/store/1/resource/322)",
    );
    expect(q).not.toContain("NOT(metadata.predicate.uri.0f683595:*)");
  });

  test("API and series toggles narrow the type clause", () => {
    const apis = buildSolrQuery({ apisOnly: true });
    expect(apis).toContain(
      "(rdfType:http\\://entryscape.com/terms/IndependentDataService OR rdfType:http\\://entryscape.com/terms/ServedByDataService)",
    );
    expect(apis).not.toContain("rdfType:http\\://www.w3.org/ns/dcat#Dataset ");

    const series = buildSolrQuery({ seriesOnly: true });
    expect(series).toContain("(rdfType:http\\://www.w3.org/ns/dcat#DatasetSeries)");

    const both = buildSolrQuery({ apisOnly: true, seriesOnly: true });
    expect(both).toContain(
      "ServedByDataService OR rdfType:http\\://www.w3.org/ns/dcat#DatasetSeries",
    );
  });

  test("defaults to all three resource types", () => {
    const q = buildSolrQuery({});
    expect(q).toContain("rdfType:http\\://www.w3.org/ns/dcat#Dataset");
    expect(q).toContain("rdfType:http\\://entryscape.com/terms/IndependentDataService");
    expect(q).toContain("rdfType:http\\://www.w3.org/ns/dcat#DatasetSeries");
  });

  test("escapes Lucene special characters in free text", () => {
    expect(escapeFreeText('a:b"c(d)e*f')).toBe('a\\:b\\"c\\(d\\)e\\*f');
    const q = buildSolrQuery({ freeText: "skol* (test)" });
    expect(q).toContain("title:skol\\**");
    expect(q).toContain("title:\\(test\\)*");
  });
});

describe("dataportalDetailUrl", () => {
  test("routes per resource type like the portal does", () => {
    expect(dataportalDetailUrl(["dataset"], "61", "6752")).toBe(
      "https://www.dataportal.se/datasets/61_6752",
    );
    expect(dataportalDetailUrl(["data_service"], "677", "32539")).toBe(
      "https://www.dataportal.se/dataservice/677_32539",
    );
    expect(dataportalDetailUrl(["dataset_series"], "275", "7269")).toBe(
      "https://www.dataportal.se/dataset-series/275_7269",
    );
  });
});

describe("datasetMetadataUrl", () => {
  test("builds the recursive turtle export URL", () => {
    expect(datasetMetadataUrl("https://admin.dataportal.se", "61", "6752")).toBe(
      "https://admin.dataportal.se/store/61/metadata/6752?recursive=dcat&format=text/turtle",
    );
  });
});

const DCT = "http://purl.org/dc/terms/";

function searchResponse() {
  return {
    results: 1,
    offset: 0,
    limit: 20,
    resource: {
      children: [
        {
          contextId: "61",
          entryId: "6752",
          info: {
            "https://admin.dataportal.se/store/61/entry/6752": {
              "http://entrystore.org/terms/resource": [
                { type: "uri", value: "https://api.sundsvall.se/Garbage/datasets/dcat#dataset" },
              ],
              [DCT + "created"]: [{ type: "literal", value: "2026-04-01T08:46:35.618+02:00" }],
              [DCT + "modified"]: [{ type: "literal", value: "2026-04-29T03:00:50.161+02:00" }],
            },
          },
          metadata: {
            "https://api.sundsvall.se/Garbage/datasets/dcat#dataset": {
              "http://www.w3.org/1999/02/22-rdf-syntax-ns#type": [
                { type: "uri", value: "http://www.w3.org/ns/dcat#Dataset" },
              ],
              [DCT + "title"]: [
                { type: "literal", lang: "en", value: "Garbage collection schedule" },
                { type: "literal", lang: "sv", value: "Sopschema Sundsvall" },
              ],
              [DCT + "description"]: [
                { type: "literal", lang: "sv", value: "Schemalagd sophämtning." },
              ],
              [DCT + "format"]: [{ type: "literal", value: "application/json" }],
              [DCT + "publisher"]: [
                { type: "uri", value: "http://dataportal.se/organisation/SE2120002411" },
              ],
              [DCT + "issued"]: [{ type: "literal", value: "2026-03-27" }],
              [DCT + "license"]: [
                { type: "uri", value: "http://creativecommons.org/publicdomain/zero/1.0/" },
              ],
              [DCT + "accessRights"]: [
                {
                  type: "uri",
                  value: "http://publications.europa.eu/resource/authority/access-right/PUBLIC",
                },
              ],
              [DCT + "conformsTo"]: [
                { type: "uri", value: "https://api.sundsvall.se/Garbage/api-docs" },
              ],
              "http://www.w3.org/ns/dcat#landingPage": [
                { type: "uri", value: "https://sundsvall.se/oppna-data" },
              ],
              "http://entryscape.com/terms/servedByDataService": [
                { type: "uri", value: "https://api.sundsvall.se/Garbage" },
              ],
              "http://www.w3.org/ns/dcat#keyword": [
                { type: "literal", lang: "sv", value: "sopor" },
                { type: "literal", lang: "en", value: "garbage" },
              ],
              "http://www.w3.org/ns/dcat#theme": [
                {
                  type: "uri",
                  value: "http://publications.europa.eu/resource/authority/data-theme/ENVI",
                },
              ],
              "http://www.w3.org/ns/dcat#distribution": [
                {
                  type: "uri",
                  value: "https://api.sundsvall.se/Garbage/datasets/dcat/distribution",
                },
              ],
            },
          },
        },
      ],
    },
    facetFields: [
      {
        name: "metadata.predicate.uri.9259d4c1",
        values: [{ name: "http://dataportal.se/organisation/SE2120002411", count: 1 }],
      },
    ],
  };
}

describe("searchDatasets", () => {
  test("parses hits and facets from the EntryStore response", async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL) => Response.json(searchResponse()));
    vi.stubGlobal("fetch", fetchMock);

    const result = await searchDatasets({
      filters: { freeText: "sopschema" },
      withFacets: true,
    });

    expect(result.total).toBe(1);
    const hit = result.hits[0]!;
    expect(hit.contextId).toBe("61");
    expect(hit.entryId).toBe("6752");
    expect(hit.resourceUri).toBe("https://api.sundsvall.se/Garbage/datasets/dcat#dataset");
    expect(hit.title).toBe("Sopschema Sundsvall");
    expect(hit.publisherUri).toBe("http://dataportal.se/organisation/SE2120002411");
    expect(hit.formats).toEqual(["application/json"]);
    expect(hit.resourceTypes).toEqual(["dataset"]);
    expect(hit.issued).toBe("2026-03-27");
    expect(hit.entryCreated).toBe("2026-04-01T08:46:35.618+02:00");
    expect(hit.entryModified).toBe("2026-04-29T03:00:50.161+02:00");
    expect(hit.keywords).toEqual(["sopor", "garbage"]);
    expect(hit.themes).toEqual([
      "http://publications.europa.eu/resource/authority/data-theme/ENVI",
    ]);
    expect(hit.licenseUri).toBe("http://creativecommons.org/publicdomain/zero/1.0/");
    expect(hit.accessRightsUri).toBe(
      "http://publications.europa.eu/resource/authority/access-right/PUBLIC",
    );
    expect(hit.conformsTo).toEqual(["https://api.sundsvall.se/Garbage/api-docs"]);
    expect(hit.landingPage).toBe("https://sundsvall.se/oppna-data");
    expect(hit.servedByDataService).toBe("https://api.sundsvall.se/Garbage");
    expect(hit.distributionCount).toBe(1);
    expect(result.facets.publisher).toEqual([
      { value: "http://dataportal.se/organisation/SE2120002411", count: 1 },
    ]);

    const calledUrl = String(fetchMock.mock.calls[0]![0]);
    expect(calledUrl).toContain("admin.dataportal.se/store/search");
    // `#` and `\` must be percent-encoded or the IRI truncates at the fragment.
    expect(calledUrl).not.toContain("#");
    expect(calledUrl).toContain("%23");
    expect(calledUrl).toContain("sort=score+desc");
  });

  test("a selected facet gets its options from a query excluding its own clause", async () => {
    const stockholmFacet = {
      results: 100,
      offset: 0,
      limit: 1,
      resource: { children: [] },
      facetFields: [
        {
          name: "metadata.predicate.uri.9259d4c1",
          values: [
            { name: "http://dataportal.se/organisation/SE2120002411", count: 3 },
            { name: "http://dataportal.se/organisation/SE2120000142", count: 287 },
          ],
        },
      ],
    };
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      // The exclusion request asks for the publisher facet only.
      const isExclusion = String(url).includes(
        `facetFields=${encodeURIComponent("metadata.predicate.uri.9259d4c1")}&`,
      );
      return Response.json(isExclusion ? stockholmFacet : searchResponse());
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await searchDatasets({
      filters: {
        freeText: "data",
        publisherUris: ["http://dataportal.se/organisation/SE2120002411"],
      },
      withFacets: true,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const exclusionUrl = decodeURIComponent(String(fetchMock.mock.calls[1]![0]));
    // Own clause dropped, the rest of the query kept.
    expect(exclusionUrl).not.toContain("metadata.predicate.uri.9259d4c1:");
    expect(exclusionUrl).toContain("title:data*");
    // The publisher facet now lists other organisations, not only the selection.
    expect(result.facets.publisher).toEqual([
      { value: "http://dataportal.se/organisation/SE2120002411", count: 3 },
      { value: "http://dataportal.se/organisation/SE2120000142", count: 287 },
    ]);
  });

  test("maps the sort option to the registry's sort parameter", async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL) => Response.json(searchResponse()));
    vi.stubGlobal("fetch", fetchMock);

    await searchDatasets({ sort: "modified_desc" });
    expect(String(fetchMock.mock.calls[0]![0])).toContain("sort=modified+desc");
  });
});

describe("fetchDatasetDetails", () => {
  test("parses the metadata export into distribution links", async () => {
    const turtle = `@prefix dcat: <http://www.w3.org/ns/dcat#> .
@prefix dct: <http://purl.org/dc/terms/> .
@prefix vcard: <http://www.w3.org/2006/vcard/ns#> .

<https://api.sundsvall.se/Garbage/datasets/dcat#dataset> a dcat:Dataset ;
  dct:title "Sopschema Sundsvall"@sv ;
  dcat:contactPoint <https://example.test/contact> ;
  dct:temporal _:period ;
  dcat:distribution <https://api.sundsvall.se/Garbage/datasets/dcat/distribution> .

<https://example.test/contact> a vcard:Organization ;
  vcard:fn "Digitalisering och IT" .

_:period a dct:PeriodOfTime ;
  dcat:startDate "2024-01-01" .

<https://api.sundsvall.se/Garbage/datasets/dcat/distribution> a dcat:Distribution ;
  dct:title "Sopschema JSON API"@sv ;
  dct:format "application/json" ;
  dct:conformsTo <https://api.sundsvall.se/Garbage/api-docs> ;
  dcat:accessURL <https://api.sundsvall.se/Garbage/2281/schedules> .
`;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async (_url: RequestInfo | URL) =>
          new Response(turtle, { headers: { "content-type": "text/turtle" } }),
      ),
    );

    const details = await fetchDatasetDetails("https://admin.dataportal.se", "61", "6752");
    expect(details?.metadata.distributions).toEqual([
      expect.objectContaining({
        title: "Sopschema JSON API",
        mediaType: "application/json",
        accessUrl: "https://api.sundsvall.se/Garbage/2281/schedules",
        conformsTo: ["https://api.sundsvall.se/Garbage/api-docs"],
      }),
    ]);
    expect(details?.markdown).toContain("# Sopschema Sundsvall");
    expect(details && "entityNt" in details.metadata).toBe(false);

    // The generic property projection: referenced entities labeled, blank
    // nodes inlined as their literal leaves.
    const byPredicate = new Map(details!.properties.map((p) => [p.predicate, p.values]));
    expect(byPredicate.get("dcat:contactPoint")).toEqual([
      { text: "Digitalisering och IT", href: "https://example.test/contact" },
    ]);
    expect(byPredicate.get("dcterms:temporal")).toEqual([{ text: "dcat:startDate: 2024-01-01" }]);
    expect(byPredicate.get("rdf:type")).toEqual([
      { text: "http://www.w3.org/ns/dcat#Dataset", href: "http://www.w3.org/ns/dcat#Dataset" },
    ]);
  });
});

describe("resolveOrganisationNames", () => {
  test("resolves kommun org numbers locally without fetching", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const names = await resolveOrganisationNames("https://admin.dataportal.se", [
      "http://dataportal.se/organisation/SE2120002411",
    ]);
    expect(names["http://dataportal.se/organisation/SE2120002411"]).toBe("Sundsvalls kommun");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("falls back to a batched resource lookup for unknown organisations", async () => {
    const orgUri = "http://dataportal.se/organisation/SE2021005521";
    const fetchMock = vi.fn(async () =>
      Response.json({
        results: 1,
        offset: 0,
        limit: 20,
        resource: {
          children: [
            {
              contextId: "1",
              entryId: "2",
              metadata: {
                [orgUri]: {
                  "http://xmlns.com/foaf/0.1/name": [{ type: "literal", value: "Testmyndigheten" }],
                },
              },
            },
          ],
        },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const names = await resolveOrganisationNames("https://admin.dataportal.se", [orgUri]);
    expect(names[orgUri]).toBe("Testmyndigheten");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
