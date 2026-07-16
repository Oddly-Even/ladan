/**
 * The integration registry is the single aggregation point every chain
 * surface derives its tool/integration list from — these checks catch a
 * malformed descriptor before it fans out across Översikt, Flöde, and the
 * /integrations hub.
 */
import { describe, expect, it } from "vitest";

import { INTEGRATIONS } from "@/lib/integrations/registry";
import sv from "@/messages/sv.json";
import en from "@/messages/en.json";

describe("integration registry", () => {
  it("descriptor keys are unique", () => {
    const keys = INTEGRATIONS.map((d) => d.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("every descriptor is complete", () => {
    for (const d of INTEGRATIONS) {
      expect(d.vendorLabel.length).toBeGreaterThan(0);
      expect(d.hubHref.startsWith("/integrations/")).toBe(true);
      expect(typeof d.listConnections).toBe("function");
    }
  });

  it("every descriptionKey resolves in both message catalogs", () => {
    const svHub = (sv as Record<string, Record<string, unknown>>).IntegrationsHub ?? {};
    const enHub = (en as Record<string, Record<string, unknown>>).IntegrationsHub ?? {};
    for (const d of INTEGRATIONS) {
      expect(typeof svHub[d.descriptionKey], `sv IntegrationsHub.${d.descriptionKey}`).toBe(
        "string",
      );
      expect(typeof enHub[d.descriptionKey], `en IntegrationsHub.${d.descriptionKey}`).toBe(
        "string",
      );
    }
  });
});
