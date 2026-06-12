import { DataFactory, Writer, type Quad, type Quad_Object } from "n3";
import { createHash } from "node:crypto";

const { namedNode, blankNode, literal, quad } = DataFactory;

function termKey(
  t: { termType: string; value: string; language?: string; datatype?: { value: string } },
  bnodeLabels: Map<string, string>,
): string {
  if (t.termType === "BlankNode") return bnodeLabels.get(t.value) ?? "~"; // unlabeled placeholder
  if (t.termType === "Literal") {
    return JSON.stringify(["L", t.value, t.language || "", t.datatype?.value || ""]);
  }
  return JSON.stringify(["N", t.value]);
}

/**
 * Deterministically canonicalize a small subgraph: relabel blank nodes by
 * iterative signature hashing (sufficient for typical DCAT shapes), then
 * return sorted N-Triples-like lines.
 */
export function canonicalLines(quads: Quad[]): string[] {
  const bnodes = new Set<string>();
  for (const q of quads) {
    if (q.subject.termType === "BlankNode") bnodes.add(q.subject.value);
    if (q.object.termType === "BlankNode") bnodes.add(q.object.value);
  }
  let labels = new Map<string, string>();
  // Iterate signatures a few rounds so nested blank nodes stabilize.
  for (let round = 0; round < 3; round++) {
    const next = new Map<string, string>();
    for (const b of bnodes) {
      const sig = quads
        .filter(
          (q) =>
            (q.subject.termType === "BlankNode" && q.subject.value === b) ||
            (q.object.termType === "BlankNode" && q.object.value === b),
        )
        .map((q) => {
          const pos = q.subject.termType === "BlankNode" && q.subject.value === b ? "S" : "O";
          return [
            pos,
            termKey(q.subject, labels),
            q.predicate.value,
            termKey(q.object, labels),
          ].join("|");
        })
        .sort()
        .join("\n");
      next.set(b, createHash("sha256").update(sig).digest("hex").slice(0, 16));
    }
    labels = next;
  }
  // Disambiguate identical labels (truly symmetric bnodes) by suffixing order of appearance.
  const seen = new Map<string, number>();
  for (const b of [...bnodes].sort((a, z) => (labels.get(a)! < labels.get(z)! ? -1 : 1))) {
    const l = labels.get(b)!;
    const n = seen.get(l) ?? 0;
    seen.set(l, n + 1);
    labels.set(b, `${l}.${n}`);
  }
  return quads
    .map(
      (q) => `${termKey(q.subject, labels)} <${q.predicate.value}> ${termKey(q.object, labels)} .`,
    )
    .sort();
}

/** Stable content hash of a subgraph, independent of quad order and blank-node labels. */
export function hashQuads(quads: Quad[]): string {
  return createHash("sha256").update(canonicalLines(quads).join("\n")).digest("hex");
}

/** Serialize quads to N-Triples (for storage). */
export function toNTriples(quads: Quad[]): string {
  const writer = new Writer({ format: "N-Triples" });
  let out = "";
  writer.addQuads(quads);
  writer.end((err, result) => {
    if (err) throw err;
    out = result;
  });
  return out;
}

/** Move all quads to the default graph (e.g. after extracting a TriG named-graph payload). */
export function toDefaultGraph(quads: Quad[]): Quad[] {
  return quads.map((q) =>
    q.graph.termType === "DefaultGraph" ? q : quad(q.subject, q.predicate, q.object as Quad_Object),
  );
}

/** Rewrite the subject of all quads matching `from` IRI to `to` IRI. */
export function resubject(quads: Quad[], from: string, to: string): Quad[] {
  return quads.map((q) =>
    q.subject.termType === "NamedNode" && q.subject.value === from
      ? quad(namedNode(to), q.predicate, q.object as Quad_Object)
      : q,
  );
}

export { namedNode, blankNode, literal, quad };
