import { describe, expect, it } from "vitest";
import { managementOpTitle, SV_MANAGEMENT_TITLE_KEYS } from "@/lib/mcp/i18n/management-titles";
import { MANAGEMENT_OPS } from "@/lib/mcp/tools/management/registry";

describe("management op title catalog", () => {
  it("has a Swedish title for every registry op (add one when adding an op)", () => {
    const missing = MANAGEMENT_OPS.map((op) => op.name).filter(
      (name) => !SV_MANAGEMENT_TITLE_KEYS.has(name),
    );
    expect(missing).toEqual([]);
  });

  it("has no orphaned titles for ops that no longer exist", () => {
    const known = new Set(MANAGEMENT_OPS.map((op) => op.name));
    const orphaned = [...SV_MANAGEMENT_TITLE_KEYS].filter((name) => !known.has(name));
    expect(orphaned).toEqual([]);
  });

  it("resolves sv titles and falls back to the registry title for en", () => {
    expect(managementOpTitle("list_dataset_sources", "sv")).toBe("Lista datasetkällor");
    expect(managementOpTitle("list_dataset_sources", "en")).toBeUndefined();
  });
});
