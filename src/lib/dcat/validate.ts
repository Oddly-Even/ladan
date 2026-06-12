import type { Quad } from "n3";
import { partition } from "./rdf/partition";
import { classIriMap, type Profile } from "./profiles";
import { iri, CC0 } from "./rdf/namespaces";

export interface Finding {
  severity: "error" | "warning";
  entity: string;
  entityClass: string;
  message: string;
}

/**
 * Rule-based validation against a profile's mandatory/recommended property
 * tables (derived from the DIGG RDForms bundles / SEMIC spec), plus the
 * DCAT-AP-SE harvesting rules: absolute IRIs, no blank nodes for primary
 * classes, catalog license fixed to CC0.
 */
export function validate(quads: Quad[], profile: Profile): Finding[] {
  const findings: Finding[] = [];
  const classes = classIriMap(profile);
  const entities = partition(quads);

  // Blank-node subjects of profiled classes (SE harvest rule).
  if (profile.rules.noBlankNodesFor?.length) {
    const banned = new Set(profile.rules.noBlankNodesFor.map(iri));
    const rdfType = iri("rdf:type");
    const blankTyped = new Map<string, string>();
    for (const q of quads) {
      if (
        q.subject.termType === "BlankNode" &&
        q.predicate.value === rdfType &&
        banned.has(q.object.value)
      ) {
        blankTyped.set(q.subject.value, q.object.value);
      }
    }
    for (const [b, t] of blankTyped) {
      findings.push({
        severity: "error",
        entity: `_:${b}`,
        entityClass: t,
        message: `Instances of this class must have a stable absolute IRI, not a blank node (dataportal.se harvesting rule)`,
      });
    }
  }

  for (const e of entities) {
    if (!/^[a-z][a-z0-9+.-]*:/i.test(e.uri)) {
      findings.push({
        severity: "error",
        entity: e.uri,
        entityClass: "",
        message: "Entity IRI is not absolute",
      });
    }
    for (const t of e.types) {
      const cp = classes.get(t);
      if (!cp) continue;
      const present = new Set(
        e.quads.filter((q) => q.subject.value === e.uri).map((q) => q.predicate.value),
      );
      for (const p of cp.mandatory) {
        // DIGG's official "mandatory only" example omits dcterms:format on
        // distributions exposed via dcat:accessService — the format then
        // belongs to the service, so we don't require it on the distribution.
        if (
          p === "dcterms:format" &&
          cp.curie === "dcat:Distribution" &&
          present.has(iri("dcat:accessService"))
        )
          continue;
        if (!present.has(iri(p))) {
          findings.push({
            severity: "error",
            entity: e.uri,
            entityClass: cp.curie,
            message: `Missing mandatory property ${p}`,
          });
        }
      }
      for (const p of cp.recommended) {
        if (!present.has(iri(p))) {
          findings.push({
            severity: "warning",
            entity: e.uri,
            entityClass: cp.curie,
            message: `Missing recommended property ${p}`,
          });
        }
      }
      if (cp.curie === "dcat:Catalog" && profile.rules.catalogLicenseMustBeCC0) {
        const lic = e.quads.find(
          (q) => q.subject.value === e.uri && q.predicate.value === iri("dcterms:license"),
        );
        if (lic && lic.object.value !== CC0) {
          findings.push({
            severity: "error",
            entity: e.uri,
            entityClass: cp.curie,
            message: `Catalog license must be exactly <${CC0}> (CC0), found <${lic.object.value}>`,
          });
        }
      }
    }
  }
  return findings;
}

export function summarize(findings: Finding[]): { errors: number; warnings: number } {
  return {
    errors: findings.filter((f) => f.severity === "error").length,
    warnings: findings.filter((f) => f.severity === "warning").length,
  };
}
