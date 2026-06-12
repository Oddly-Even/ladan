import type { Quad } from "n3";
import { NS } from "./namespaces";

/**
 * Minimal RDF/XML serializer. dataportal.se's harvester requires RDF/XML, and
 * no maintained JS serializer exists, so we emit it ourselves:
 * one rdf:Description per subject, blank nodes via rdf:nodeID.
 */

const escapeText = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttr = (s: string) => escapeText(s).replace(/"/g, "&quot;");

const NCNAME = /^[A-Za-z_][A-Za-z0-9_.-]*$/;

function splitIri(iriStr: string): [string, string] | null {
  for (const sep of ["#", "/"]) {
    const i = iriStr.lastIndexOf(sep);
    if (i > 0 && i < iriStr.length - 1) {
      const local = iriStr.slice(i + 1);
      if (NCNAME.test(local)) return [iriStr.slice(0, i + 1), local];
    }
  }
  return null;
}

export function toRdfXml(quads: Quad[]): string {
  const prefixes = new Map<string, string>(Object.entries(NS).map(([p, ns]) => [ns, p]));
  let autoN = 0;
  const usedNs = new Map<string, string>(); // ns -> prefix
  usedNs.set(NS.rdf, "rdf");

  const predName = (iriStr: string): string => {
    const parts = splitIri(iriStr);
    if (!parts) throw new Error(`Cannot QName-ify predicate IRI: ${iriStr}`);
    const [ns, local] = parts;
    let prefix = usedNs.get(ns);
    if (!prefix) {
      prefix = prefixes.get(ns) ?? `ns${autoN++}`;
      usedNs.set(ns, prefix);
    }
    return `${prefix}:${local}`;
  };

  const bySubject = new Map<string, Quad[]>();
  for (const q of quads) {
    const key = (q.subject.termType === "BlankNode" ? "_:" : "") + q.subject.value;
    let list = bySubject.get(key);
    if (!list) bySubject.set(key, (list = []));
    list.push(q);
  }

  const bodies: string[] = [];
  for (const [subject, sQuads] of bySubject) {
    const about = subject.startsWith("_:")
      ? ` rdf:nodeID="b${escapeAttr(subject.slice(2))}"`
      : ` rdf:about="${escapeAttr(subject)}"`;
    const props: string[] = [];
    for (const q of sQuads) {
      const p = predName(q.predicate.value);
      const o = q.object;
      if (o.termType === "NamedNode") {
        props.push(`    <${p} rdf:resource="${escapeAttr(o.value)}"/>`);
      } else if (o.termType === "BlankNode") {
        props.push(`    <${p} rdf:nodeID="b${escapeAttr(o.value)}"/>`);
      } else {
        const lit = o as { value: string; language?: string; datatype?: { value: string } };
        let attrs = "";
        if (lit.language) attrs = ` xml:lang="${escapeAttr(lit.language)}"`;
        else if (lit.datatype && lit.datatype.value !== "http://www.w3.org/2001/XMLSchema#string")
          attrs = ` rdf:datatype="${escapeAttr(lit.datatype.value)}"`;
        props.push(`    <${p}${attrs}>${escapeText(o.value)}</${p}>`);
      }
    }
    bodies.push(`  <rdf:Description${about}>\n${props.join("\n")}\n  </rdf:Description>`);
  }

  const nsAttrs = [...usedNs.entries()]
    .map(([ns, p]) => `xmlns:${p}="${escapeAttr(ns)}"`)
    .join("\n         ");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<rdf:RDF ${nsAttrs}>\n${bodies.join("\n")}\n</rdf:RDF>\n`;
}
