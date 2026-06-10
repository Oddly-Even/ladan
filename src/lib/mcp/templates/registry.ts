/**
 * In-memory registry of MCP templates. Populated at module load by the
 * `src/mcp-templates/index.ts` barrel — which is imported for its
 * side-effect from `tool-registry.ts` so any code path that materializes a
 * template-backed server forces template registration to happen first.
 *
 * Templates are keyed by id (string, kebab-case-ish but free-form). A
 * second registration with the same id wins and logs a warning — useful
 * during HMR; harmless in production where the barrel runs once.
 */
import { logger } from "@/lib/logger";
import type { McpTemplate } from "./types";

const registry = new Map<string, McpTemplate>();

/** Identity helper that gives the operator's editor inference. */
export function defineMcpTemplate<T extends McpTemplate>(template: T): T {
  return template;
}

/** Side-effect registration — call from `src/mcp-templates/index.ts`. */
export function registerMcpTemplate(template: McpTemplate): void {
  const existing = registry.get(template.id);
  if (existing) {
    // Dev HMR re-evaluates the template modules while this Map survives, so a
    // re-registration of the same definition is routine noise (debug). Only a
    // DIFFERENT definition claiming an existing id deserves the warning.
    const sameDefinition =
      existing.name === template.name && existing.description === template.description;
    if (sameDefinition) {
      logger.debug({ id: template.id }, "mcp template re-registered (HMR); latest wins");
    } else {
      logger.warn({ id: template.id }, "mcp template registered twice; the latest definition wins");
    }
  }
  registry.set(template.id, template);
}

export function getMcpTemplate(id: string): McpTemplate | null {
  return registry.get(id) ?? null;
}

export function listMcpTemplates(): McpTemplate[] {
  return [...registry.values()];
}
