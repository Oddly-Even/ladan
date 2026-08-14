/**
 * Grounding MCP template: end-to-end + pure-function coverage.
 *
 * 1. `formatGroundingResponse` produces Swedish labels for sv-* locales,
 *    English labels otherwise, and assembles ISO + long date strings from
 *    `Intl.DateTimeFormat` in the configured timezone.
 * The wire path (the grounding system mount over instance settings) is
 * covered by tests/integration/system-mounts.test.ts.
 */
import { afterAll, describe, expect, it } from "vitest";

import { formatGroundingResponse } from "@/lib/mcp/tools/grounding";
import { closeQueueConnections } from "@/lib/queue/queues";
// Side-effect: register the bundled `grounding` template.
import "@/mcp-templates";

afterAll(async () => {
  await closeQueueConnections();
});

type TextBlock = { type: "text"; text: string };
type CallToolPayload = { content: Array<TextBlock | { type: string }> };

function textBlock(result: unknown): string {
  const r = result as CallToolPayload;
  const first = r.content.find((b): b is TextBlock => b.type === "text");
  if (!first) throw new Error(`no text content block: ${JSON.stringify(r.content)}`);
  return first.text;
}

describe("formatGroundingResponse", () => {
  // 2026-05-21 12:00:00 Europe/Stockholm == 2026-05-21T10:00:00Z
  const FIXED = new Date("2026-05-21T10:00:00Z");

  it("renders Swedish labels and locale-formatted date for sv-SE", () => {
    const out = formatGroundingResponse(
      {
        organizationName: "Sundsvalls kommun",
        language: "sv-SE",
        timezone: "Europe/Stockholm",
        extraContext: "Räkenskapsår: 1 jan – 31 dec.",
      },
      FIXED,
    );
    const text = textBlock(out);
    expect(text).toContain("## Aktuell kontext");
    expect(text).toContain("Sundsvalls kommun");
    expect(text).toContain("sv-SE");
    expect(text).toContain("Europe/Stockholm");
    expect(text).toContain("2026-05-21");
    // Long date contains the Swedish weekday + month. ICU spells these
    // lowercase in sv-SE: torsdag (Thursday), maj (May).
    expect(text.toLowerCase()).toContain("torsdag");
    expect(text.toLowerCase()).toContain("maj");
    expect(text).toContain("## Övrig kontext");
    expect(text).toContain("Räkenskapsår: 1 jan – 31 dec.");
  });

  it("falls back to English labels for non-sv locales", () => {
    const out = formatGroundingResponse(
      {
        organizationName: "City of Springfield",
        language: "en-US",
        timezone: "America/New_York",
      },
      FIXED,
    );
    const text = textBlock(out);
    expect(text).toContain("## Current context");
    expect(text).toContain("City of Springfield");
    expect(text).toContain("en-US");
    expect(text).toContain("America/New_York");
    // 2026-05-21T10:00:00Z is 2026-05-21 06:00 EDT, still the 21st.
    expect(text).toContain("2026-05-21");
    expect(text.toLowerCase()).toContain("thursday");
    expect(text).not.toContain("## Additional context");
  });

  it("omits the extra-context section when the parameter is blank", () => {
    const out = formatGroundingResponse(
      {
        organizationName: "Org",
        language: "sv-SE",
        timezone: "Europe/Stockholm",
        extraContext: "   ",
      },
      FIXED,
    );
    expect(textBlock(out)).not.toContain("## Övrig kontext");
  });
});
