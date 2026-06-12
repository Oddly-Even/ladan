/**
 * Probe a URL for the add-source dialog: is it a DCAT catalog snapshot or a
 * DCAT-AP Feeds stream, and what does it contain? Best-effort — any fetch or
 * parse failure returns null.
 */
import { NS } from "../rdf/namespaces";
import { detectFormat, parseRdf } from "../rdf/parse";
import { toDefaultGraph } from "../rdf/hash";
import { partition } from "../rdf/partition";
import type { DcatStreamKind } from "./types";

export type DcatProbeResult = {
  kind: DcatStreamKind;
  /** dcterms:title of the catalog / stream when present. */
  title: string | null;
  datasetCount: number;
  datasetSeriesCount: number;
  dataServiceCount: number;
  distributionCount: number;
};

export async function probeDcat(url: string): Promise<DcatProbeResult | null> {
  try {
    const res = await fetch(url, {
      headers: {
        accept:
          "application/trig, application/rdf+xml;q=0.9, text/turtle;q=0.9, application/ld+json;q=0.5",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    const contentType = res.headers.get("content-type") ?? undefined;
    if (contentType?.includes("ld+json")) return null;
    const content = await res.text();
    const quads = await parseRdf(content, detectFormat({ contentType, path: url, content }), url);
    if (quads.length === 0) return null;

    const versionOfPath = quads.find((q) => q.predicate.value === NS.ldes + "versionOfPath")?.object
      .value;
    const kind: DcatStreamKind =
      versionOfPath === NS.as + "object"
        ? "dcat-ap-feed"
        : versionOfPath
          ? "versioned-ldes"
          : "snapshot";

    const flat = toDefaultGraph(quads);
    const entities = partition(flat);
    const ofType = (type: string) => entities.filter((e) => e.types.includes(type)).length;
    const title =
      flat.find(
        (q) =>
          q.predicate.value === NS.dcterms + "title" &&
          flat.some(
            (t) =>
              t.subject.value === q.subject.value &&
              t.predicate.value === NS.rdf + "type" &&
              (t.object.value === NS.dcat + "Catalog" ||
                t.object.value === NS.ldes + "EventStream"),
          ),
      )?.object.value ?? null;

    return {
      kind,
      title,
      datasetCount: ofType(NS.dcat + "Dataset"),
      datasetSeriesCount: ofType(NS.dcat + "DatasetSeries"),
      dataServiceCount: ofType(NS.dcat + "DataService"),
      distributionCount: ofType(NS.dcat + "Distribution"),
    };
  } catch {
    return null;
  }
}
