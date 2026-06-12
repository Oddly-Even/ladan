import type { Quad } from "n3";

export interface Entity {
  /** Canonical IRI of the entity (named-node subject). */
  uri: string;
  /** rdf:type IRIs of the entity. */
  types: string[];
  /** All quads in this entity's subgraph (named subject + reachable blank-node closure). */
  quads: Quad[];
}

const RDF_TYPE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type";

/**
 * Partition a graph into entities: one per named-node subject, each including
 * the closure of blank nodes reachable through objects (blank nodes shared by
 * several entities are duplicated into each).
 */
export function partition(quads: Quad[]): Entity[] {
  const bySubject = new Map<string, Quad[]>();
  for (const q of quads) {
    const key = q.subject.termType === "BlankNode" ? "_:" + q.subject.value : q.subject.value;
    let list = bySubject.get(key);
    if (!list) bySubject.set(key, (list = []));
    list.push(q);
  }

  const entities: Entity[] = [];
  for (const [key, subjectQuads] of bySubject) {
    if (key.startsWith("_:")) continue; // blank subjects are pulled in via closure
    const collected: Quad[] = [];
    const visited = new Set<string>();
    const stack: Quad[][] = [subjectQuads];
    while (stack.length) {
      for (const q of stack.pop()!) {
        collected.push(q);
        if (q.object.termType === "BlankNode") {
          const bKey = "_:" + q.object.value;
          if (!visited.has(bKey)) {
            visited.add(bKey);
            const bQuads = bySubject.get(bKey);
            if (bQuads) stack.push(bQuads);
          }
        }
      }
    }
    const types = subjectQuads
      .filter((q) => q.predicate.value === RDF_TYPE && q.object.termType === "NamedNode")
      .map((q) => q.object.value);
    entities.push({ uri: key, types, quads: collected });
  }
  return entities;
}
