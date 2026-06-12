import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Parser } from "n3";
import { describe, expect, test } from "vitest";

import { hashQuads } from "@/lib/dcat/rdf/hash";
import { parseRdf, detectFormat } from "@/lib/dcat/rdf/parse";
import { partition } from "@/lib/dcat/rdf/partition";
import { toRdfXml } from "@/lib/dcat/rdf/rdfxml-writer";
import { getProfile } from "@/lib/dcat/profiles";
import { validate } from "@/lib/dcat/validate";

const FIX = join(__dirname, "..", "fixtures", "dcat");
const fixture = (name: string) => readFileSync(join(FIX, name), "utf8");

describe("dcat rdf parsing", () => {
  test("parses official Turtle example", async () => {
    const quads = await parseRdf(fixture("obligatoriskt.ttl"), "turtle");
    expect(quads.length).toBeGreaterThan(15);
  });

  test("parses official RDF/XML example", async () => {
    const content = fixture("rekommenderat.rdf");
    expect(detectFormat({ content })).toBe("rdfxml");
    const quads = await parseRdf(content, "rdfxml");
    expect(quads.length).toBeGreaterThan(30);
  });
});

describe("dcat partition + hash", () => {
  test("partitions catalog into entities", async () => {
    const quads = await parseRdf(fixture("obligatoriskt.ttl"), "turtle");
    const entities = partition(quads);
    const uris = entities.map((e) => e.uri);
    expect(uris).toContain("https://example.com/catalog1");
    expect(uris).toContain("https://example.com/dataset1");
    expect(uris).toContain("https://example.com/distribution1");
  });

  test("hash is independent of statement order and blank labels", () => {
    const a = new Parser()
      .parse(`@prefix dcat: <http://www.w3.org/ns/dcat#>. @prefix dct: <http://purl.org/dc/terms/>.
      <urn:x> a dcat:Dataset ; dct:title "T"@sv ; dct:temporal [ dcat:startDate "2024-01-01" ] .`);
    const b = new Parser()
      .parse(`@prefix dcat: <http://www.w3.org/ns/dcat#>. @prefix dct: <http://purl.org/dc/terms/>.
      <urn:x> dct:temporal _:zz . _:zz dcat:startDate "2024-01-01" . <urn:x> dct:title "T"@sv ; a dcat:Dataset .`);
    expect(hashQuads(a)).toBe(hashQuads(b));
  });

  test("hash changes when content changes", () => {
    const a = new Parser().parse(`<urn:x> <urn:p> "1" .`);
    const b = new Parser().parse(`<urn:x> <urn:p> "2" .`);
    expect(hashQuads(a)).not.toBe(hashQuads(b));
  });
});

describe("dcat RDF/XML writer", () => {
  test("round-trips the official example", async () => {
    const quads = await parseRdf(fixture("obligatoriskt.ttl"), "turtle");
    const xml = toRdfXml(quads);
    const back = await parseRdf(xml, "rdfxml");
    expect(back.length).toBe(quads.length);
    // Graph-level equivalence via entity hashes
    const h = (qs: typeof quads) =>
      partition(qs)
        .map((e) => `${e.uri}:${hashQuads(e.quads)}`)
        .sort()
        .join("|");
    expect(h(back)).toBe(h(quads));
  });
});

describe("dcat validation", () => {
  test("official mandatory example (2.x-era) shows exactly the known generational gaps under SE 3.0.1", async () => {
    const quads = await parseRdf(fixture("obligatoriskt.ttl"), "turtle");
    const errors = validate(quads, getProfile("dcat-ap-se-3.0.1")).filter(
      (f) => f.severity === "error",
    );
    // DIGG's example predates 3.x: DataService format + Agent type became mandatory since.
    expect(errors.map((f) => f.message).sort()).toEqual([
      "Missing mandatory property dcterms:format",
      "Missing mandatory property dcterms:type",
    ]);
  });

  test("detects missing mandatory publisher and non-CC0 license (SE)", () => {
    const quads = new Parser()
      .parse(`@prefix dcat: <http://www.w3.org/ns/dcat#>. @prefix dct: <http://purl.org/dc/terms/>.
      <urn:cat> a dcat:Catalog ; dct:title "t" ; dct:description "d" ;
        dct:license <http://creativecommons.org/licenses/by/4.0/> ; dcat:dataset <urn:ds> .
      <urn:ds> a dcat:Dataset ; dct:title "t" ; dct:description "d" .`);
    const findings = validate(quads, getProfile("dcat-ap-se-3.0.1"));
    const msgs = findings.filter((f) => f.severity === "error").map((f) => f.message);
    expect(msgs.some((m) => m.includes("dcterms:publisher"))).toBe(true);
    expect(msgs.some((m) => m.includes("CC0"))).toBe(true);
    // Same dataset is fine (publisher-wise) under the EU baseline
    const eu = validate(quads, getProfile("dcat-ap-3.0.1"));
    expect(eu.filter((f) => f.severity === "error" && f.entity === "urn:ds")).toEqual([]);
  });

  test("flags blank-node primary entities (harvest rule)", () => {
    const quads = new Parser().parse(`@prefix dcat: <http://www.w3.org/ns/dcat#>.
      _:d a dcat:Dataset .`);
    const findings = validate(quads, getProfile("dcat-ap-se-3.0.1"));
    expect(findings.some((f) => f.severity === "error" && f.message.includes("blank node"))).toBe(
      true,
    );
  });
});

describe("dcat EU vs SE divergence", () => {
  test("catalog without dcat:dataset is valid under EU 3.0.1 but not SE 3.0.1", () => {
    const quads = new Parser()
      .parse(`@prefix dcat: <http://www.w3.org/ns/dcat#>. @prefix dct: <http://purl.org/dc/terms/>.
      <urn:cat> a dcat:Catalog ; dct:title "t" ; dct:description "d" ; dct:publisher <urn:org> ;
        dcat:service <urn:svc> .`);
    const eu = validate(quads, getProfile("dcat-ap-3.0.1")).filter((f) => f.severity === "error");
    expect(eu).toEqual([]);
    const se = validate(quads, getProfile("dcat-ap-se-3.0.1")).filter(
      (f) => f.severity === "error",
    );
    expect(
      se.some((f) => f.message.includes("dcat:dataset") || f.message.includes("dcterms:license")),
    ).toBe(true);
  });

  test("Agent dcterms:type mandatory in SE, recommended in EU", () => {
    const quads = new Parser().parse(`@prefix foaf: <http://xmlns.com/foaf/0.1/>.
      <urn:org> a foaf:Agent ; foaf:name "Org" .`);
    const se = validate(quads, getProfile("dcat-ap-se-3.0.1")).filter(
      (f) => f.severity === "error",
    );
    expect(se.some((f) => f.message.includes("dcterms:type"))).toBe(true);
    const eu = validate(quads, getProfile("dcat-ap-3.0.1")).filter((f) => f.severity === "error");
    expect(eu).toEqual([]);
  });

  test("DatasetSeries is profiled in both", () => {
    const quads = new Parser().parse(`@prefix dcat: <http://www.w3.org/ns/dcat#>.
      <urn:series> a dcat:DatasetSeries .`);
    for (const p of ["dcat-ap-3.0.1", "dcat-ap-se-3.0.1"]) {
      const errs = validate(quads, getProfile(p)).filter((f) => f.severity === "error");
      expect(errs.some((f) => f.message.includes("dcterms:title"))).toBe(true);
    }
  });
});
