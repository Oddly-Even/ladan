/**
 * Inline `[n]` citation markers become markdown links against the citing
 * tool's citations; non-navigable sources and unknown numbers stay plain, and
 * existing markdown links are never rewritten.
 */
import { describe, expect, it } from "vitest";

import { lastToolCitations, linkifyCitationMarkers } from "@/lib/mcp/chat/citation-links";

const cite = (n: number, source_url: string) => ({ n, source_url });

describe("linkifyCitationMarkers", () => {
  it("links markers to their citation URLs, including app-relative ones", () => {
    const out = linkifyCitationMarkers("Se [1] och [2].", [
      cite(1, "https://example.com/page"),
      cite(2, "/api/collections/kb/files/abc/download"),
    ]);
    expect(out).toBe(
      "Se [\\[1\\]](https://example.com/page) och [\\[2\\]](/api/collections/kb/files/abc/download).",
    );
  });

  it("leaves markers plain for non-navigable or missing citations", () => {
    const citations = [cite(1, "source-document://ext-1"), cite(2, "ladan://collection/kb/file/x")];
    expect(linkifyCitationMarkers("Enligt [1], [2] och [3].", citations)).toBe(
      "Enligt [1], [2] och [3].",
    );
  });

  it("does not rewrite existing markdown links", () => {
    const text = "Läs [1](https://other.example) och [hela sidan](https://example.com).";
    expect(linkifyCitationMarkers(text, [cite(1, "https://example.com/1")])).toBe(text);
  });

  it("handles adjacent markers", () => {
    expect(linkifyCitationMarkers("Fakta.[1][2]", [cite(1, "/a"), cite(2, "/b")])).toBe(
      "Fakta.[\\[1\\]](/a)[\\[2\\]](/b)",
    );
  });
});

describe("lastToolCitations", () => {
  const toolPart = (citations: unknown, state = "output-available") => ({
    type: "dynamic-tool",
    state,
    output: { text: "", citations },
  });

  it("returns the last completed tool call's citations", () => {
    const parts = [toolPart([cite(1, "/first")]), { type: "text" }, toolPart([cite(1, "/second")])];
    expect(lastToolCitations(parts)).toEqual([cite(1, "/second")]);
  });

  it("skips tools without citations, incomplete calls, and empty messages", () => {
    expect(
      lastToolCitations([toolPart([cite(1, "/kept")]), toolPart([]), toolPart(undefined)]),
    ).toEqual([cite(1, "/kept")]);
    expect(lastToolCitations([toolPart([cite(1, "/x")], "input-available")])).toEqual([]);
    expect(lastToolCitations([{ type: "text" }])).toEqual([]);
  });
});
