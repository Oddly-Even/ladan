import { iri } from "./rdf/namespaces";

export type Requirement = "mandatory" | "recommended";

export interface ClassProfile {
  /** Property CURIEs by requirement level. */
  mandatory: string[];
  recommended: string[];
}

export interface Profile {
  id: string;
  label: string;
  /** Keyed by class CURIE (e.g. "dcat:Dataset"). */
  classes: Record<string, ClassProfile>;
  /** Extra profile-wide rules (applied by the validator). */
  rules: {
    catalogLicenseMustBeCC0?: boolean;
    /** Class CURIEs whose instances must NOT be blank nodes (SE harvest rule). */
    noBlankNodesFor?: string[];
  };
}

/**
 * DCAT-AP 3.0.1 (EU/SEMIC — Recommendation published 2025-10-27, the current
 * EU baseline). Mandatory sets verified against the official SHACL
 * (sh:minCount 1). Notable vs older versions: dcat:dataset is NOT mandatory
 * on Catalog (a catalog may contain only data services); DatasetSeries is a
 * first-class class.
 */
export const DCAT_AP_3_0_1: Profile = {
  id: "dcat-ap-3.0.1",
  label: "DCAT-AP 3.0.1",
  classes: {
    "dcat:Catalog": {
      mandatory: ["dcterms:title", "dcterms:description", "dcterms:publisher"],
      recommended: [
        "dcat:dataset",
        "dcat:service",
        "foaf:homepage",
        "dcterms:language",
        "dcterms:license",
        "dcterms:issued",
        "dcterms:modified",
        "dcterms:spatial",
        "dcat:themeTaxonomy",
      ],
    },
    "dcat:Dataset": {
      mandatory: ["dcterms:title", "dcterms:description"],
      recommended: [
        "dcat:contactPoint",
        "dcat:distribution",
        "dcat:keyword",
        "dcterms:publisher",
        "dcterms:spatial",
        "dcterms:temporal",
        "dcat:theme",
      ],
    },
    "dcat:DatasetSeries": {
      mandatory: ["dcterms:title", "dcterms:description"],
      recommended: ["dcat:contactPoint", "dcterms:spatial", "dcterms:publisher"],
    },
    "dcat:Distribution": {
      mandatory: ["dcat:accessURL"],
      recommended: [
        "dcatap:availability",
        "dcterms:description",
        "dcterms:format",
        "dcterms:license",
      ],
    },
    "dcat:DataService": {
      mandatory: ["dcterms:title", "dcat:endpointURL"],
      recommended: [
        "dcat:endpointDescription",
        "dcat:servesDataset",
        "dcterms:conformsTo",
        "dcat:contactPoint",
        "dcat:keyword",
        "dcterms:publisher",
        "dcat:theme",
      ],
    },
    "foaf:Agent": { mandatory: ["foaf:name"], recommended: ["dcterms:type"] },
  },
  rules: {},
};

/**
 * DCAT-AP-SE 3.0.1 (DIGG, published 2024-11-25 — the live spec at
 * https://docs.dataportal.se/dcat/sv/). Derived from the authoritative
 * RDForms bundle (min>=1 mandatory, pref=1 recommended). Stricter than the EU
 * baseline throughout: publisher mandatory on Dataset, catalog license fixed
 * to CC0, dcat:dataset still mandatory on Catalog, format mandatory on
 * Distribution and DataService, Agent requires dcterms:type.
 */
export const DCAT_AP_SE_3_0_1: Profile = {
  id: "dcat-ap-se-3.0.1",
  label: "DCAT-AP-SE 3.0.1",
  classes: {
    "dcat:Catalog": {
      mandatory: [
        "dcterms:title",
        "dcterms:description",
        "dcterms:publisher",
        "dcterms:license",
        "dcat:dataset",
      ],
      recommended: [
        "dcterms:issued",
        "dcterms:language",
        "dcterms:modified",
        "foaf:homepage",
        "dcterms:spatial",
        "dcat:themeTaxonomy",
      ],
    },
    "dcat:Dataset": {
      mandatory: ["dcterms:title", "dcterms:description", "dcterms:publisher"],
      recommended: [
        "dcat:contactPoint",
        "dcat:keyword",
        "dcat:theme",
        "dcterms:issued",
        "dcterms:spatial",
        "dcterms:temporal",
        "dcterms:accessRights",
        "dcat:distribution",
        "dcterms:conformsTo",
      ],
    },
    "dcat:DatasetSeries": {
      mandatory: ["dcterms:title", "dcterms:description", "dcterms:publisher"],
      recommended: [
        "dcat:contactPoint",
        "dcat:keyword",
        "dcat:theme",
        "dcterms:conformsTo",
        "dcterms:issued",
        "dcterms:spatial",
        "dcterms:temporal",
      ],
    },
    "dcat:Distribution": {
      mandatory: ["dcat:accessURL", "dcterms:format"],
      recommended: ["dcterms:description", "dcatap:availability", "dcterms:license"],
    },
    "dcat:DataService": {
      mandatory: ["dcterms:title", "dcat:endpointURL", "dcterms:format"],
      recommended: [
        "dcat:endpointDescription",
        "dcat:contactPoint",
        "dcat:keyword",
        "dcterms:accessRights",
        "dcterms:license",
      ],
    },
    "foaf:Agent": {
      mandatory: ["foaf:name", "dcterms:type"],
      recommended: ["dcterms:description", "dcterms:identifier", "org:classification"],
    },
    "vcard:Organization": {
      mandatory: ["vcard:fn", "vcard:hasEmail"],
      recommended: ["vcard:hasTelephone", "vcard:hasAddress"],
    },
    "vcard:Individual": {
      mandatory: ["vcard:fn", "vcard:hasEmail"],
      recommended: ["vcard:hasTelephone", "vcard:hasAddress"],
    },
  },
  rules: {
    catalogLicenseMustBeCC0: true,
    noBlankNodesFor: [
      "dcat:Catalog",
      "dcat:Dataset",
      "dcat:Distribution",
      "dcat:DataService",
      "foaf:Agent",
      "vcard:Organization",
      "vcard:Individual",
    ],
  },
};

export const PROFILES: Record<string, Profile> = {
  [DCAT_AP_3_0_1.id]: DCAT_AP_3_0_1,
  [DCAT_AP_SE_3_0_1.id]: DCAT_AP_SE_3_0_1,
};

export function getProfile(id: string): Profile {
  const p = PROFILES[id];
  if (!p)
    throw new Error(`Unknown profile "${id}". Available: ${Object.keys(PROFILES).join(", ")}`);
  return p;
}

/** Full-IRI lookup of a class CURIE map. */
export function classIriMap(profile: Profile): Map<string, ClassProfile & { curie: string }> {
  const m = new Map<string, ClassProfile & { curie: string }>();
  for (const [c, cp] of Object.entries(profile.classes)) m.set(iri(c), { ...cp, curie: c });
  return m;
}
