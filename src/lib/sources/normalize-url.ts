export type NormalizedUrl = {
  hostname: string;
  pathname: string;
  origin: string;
  original: string;
};

export function normalizeForLookup(raw: string): NormalizedUrl | null {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;

  const hostname = parsed.hostname.replace(/^www\./, "").toLowerCase();
  const pathname = parsed.pathname.replace(/\/+$/, "") || "";
  const origin = `https://${hostname}`;

  return { hostname, pathname, origin, original: raw };
}

export function prefixForCount(raw: string): { exact: string; prefix: string } | null {
  const n = normalizeForLookup(raw);
  if (!n) return null;
  const base = `${n.origin}${n.pathname}`;
  return { exact: base, prefix: `${base}/` };
}

export type ScopeRelationship = "exact" | "ancestor" | "descendant" | "disjoint";

export function compareScopes(a: string, b: string): ScopeRelationship {
  const na = normalizeForLookup(a);
  const nb = normalizeForLookup(b);
  if (!na || !nb) return "disjoint";
  if (na.hostname !== nb.hostname) return "disjoint";

  const pa = na.pathname;
  const pb = nb.pathname;

  if (pa === pb) return "exact";
  // a is ancestor of b: a's path is a prefix of b
  if (pb === "" || pa === "") {
    return pa === "" ? "ancestor" : "descendant";
  }
  if (pb.startsWith(pa + "/")) return "ancestor";
  if (pa.startsWith(pb + "/")) return "descendant";
  return "disjoint";
}
