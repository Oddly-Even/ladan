/**
 * Link inline `[n]` citation markers to their cited sources. Synthesis tools
 * (`overview`, `deep_research`, `file_workbench_qa`) cite with bracketed
 * numbers that match their `structuredContent.citations`, and the chat model
 * tends to repeat those markers in its prose. The chat UIs render both as
 * markdown, so rewriting `[n]` into a markdown link makes the marker clickable
 * without a custom renderer. Markers without a matching navigable citation are
 * left as plain text.
 */
export type CitationLike = { n: number; source_url: string };

/** http(s) pages and operator-app-relative URLs (file preview/download). */
function isNavigable(url: string): boolean {
  return /^https?:\/\//i.test(url) || url.startsWith("/");
}

export function linkifyCitationMarkers(text: string, citations: CitationLike[]): string {
  if (citations.length === 0 || !text.includes("[")) return text;
  const byN = new Map(
    citations.filter((c) => isNavigable(c.source_url)).map((c) => [c.n, c.source_url]),
  );
  if (byN.size === 0) return text;
  // `(?!\()` keeps existing markdown links (`[text](url)`) untouched.
  return text.replace(/\[(\d{1,3})\](?!\()/g, (match, digits: string) => {
    const url = byN.get(Number(digits));
    return url ? `[\\[${digits}\\]](${url})` : match;
  });
}

/**
 * The citation set an assistant message's prose markers refer to: the LAST
 * tool call in the message that produced citations. The model answers from
 * the most recent retrieval, and each tool numbers its citations from 1, so
 * earlier tool calls' numbering would collide.
 */
export function lastToolCitations(
  parts: ReadonlyArray<{ type: string; state?: string; output?: unknown }>,
): CitationLike[] {
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i];
    if (part?.type !== "dynamic-tool" || part.state !== "output-available") continue;
    const output = part.output as { citations?: CitationLike[] } | null | undefined;
    if (output && Array.isArray(output.citations) && output.citations.length > 0) {
      return output.citations;
    }
  }
  return [];
}
