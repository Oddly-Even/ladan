/**
 * `datasetFileName` — the legible, collision-free naming the open-data
 * providers use so a tool call's `file_id` reads as the dataset's title
 * (not a bare provider id) in downstream chat traces.
 */
import { describe, expect, it } from "vitest";
import { datasetFileName } from "@/lib/source-catalog/providers/naming";

describe("datasetFileName", () => {
  it("leads with the slugified title and keeps the id as a suffix", () => {
    expect(datasetFileName("kolada", "G2KPI113774", "Grundskola åk 9 - betyg")).toBe(
      "kolada-grundskola-ak-9-betyg-g2kpi113774.csv",
    );
  });

  it("falls back to the id alone when no title is given (today's behavior)", () => {
    expect(datasetFileName("kolada", "G2KPI113774")).toBe("kolada-g2kpi113774.csv");
  });

  it("drops a redundant id tail when the title already encodes it", () => {
    expect(datasetFileName("socialstyrelsen", "amning", "Amning")).toBe(
      "socialstyrelsen-amning.csv",
    );
  });

  it("caps a long title at the slug limit while keeping the .csv extension", () => {
    const out = datasetFileName(
      "scb",
      "TAB1267",
      "Befolkning efter region, civilstånd, ålder och kön samt mängder av andra dimensioner",
    );
    expect(out.length).toBeLessThanOrEqual(80);
    expect(out.startsWith("scb-befolkning-efter-region")).toBe(true);
    // The id suffix must survive truncation so the name stays a unique reference.
    expect(out.endsWith("-tab1267.csv")).toBe(true);
  });
});
