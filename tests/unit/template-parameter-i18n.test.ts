/**
 * Coverage guard for operator-facing MCP template parameter copy. The config
 * dialog localizes parameter labels/descriptions via
 * `McpServers.templateParameters.templates.<id>.parameters.<key>` and falls back
 * to the template's raw English when a key is missing — so a forgotten
 * translation renders silently in English instead of failing. This test fails
 * the build instead, for templates we consider fully localized.
 *
 * Pure data: reads the catalogs + the registered template definitions, no DB.
 */
import { describe, expect, it } from "vitest";

import enMessages from "@/messages/en.json";
import svMessages from "@/messages/sv.json";
import { getMcpTemplate } from "@/lib/mcp/templates";
// Side-effect: register the bundled templates so getMcpTemplate resolves them.
import "@/mcp-templates";

// Templates whose every parameter must carry a Swedish + English catalog entry.
// Add a template id here once its operator copy is fully translated.
const FULLY_LOCALIZED_TEMPLATES = ["knowledge"] as const;

type Catalog = typeof enMessages;

function paramCopy(catalog: Catalog, templateId: string, paramKey: string) {
  const params = (
    catalog.McpServers.templateParameters.templates as Record<
      string,
      { parameters: Record<string, { label?: string; description?: string }> }
    >
  )[templateId]?.parameters;
  return params?.[paramKey];
}

describe("template parameter i18n coverage", () => {
  for (const templateId of FULLY_LOCALIZED_TEMPLATES) {
    const template = getMcpTemplate(templateId);
    if (!template) throw new Error(`template ${templateId} is not registered`);

    for (const [paramKey, decl] of Object.entries(template.parameters)) {
      it(`${templateId}.${paramKey} has sv + en label/description`, () => {
        for (const [locale, catalog] of [
          ["sv", svMessages],
          ["en", enMessages],
        ] as const) {
          const copy = paramCopy(catalog as Catalog, templateId, paramKey);
          expect(copy?.label, `${locale} label for ${templateId}.${paramKey}`).toBeTruthy();
          // Only require a description when the template declares one.
          if (decl.description) {
            expect(
              copy?.description,
              `${locale} description for ${templateId}.${paramKey}`,
            ).toBeTruthy();
          }
        }
      });
    }
  }
});
