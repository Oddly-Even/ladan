import { McpToolOverridesSchema, type McpToolOverride } from "@/lib/schemas/mcp-server";

export type McpToolOverrides = Record<string, McpToolOverride>;

export function parseToolOverrides(value: unknown): McpToolOverrides {
  return McpToolOverridesSchema.parse(value ?? {});
}

export function descriptionOverrideFor(overrides: unknown, toolName: string): string | undefined {
  const parsed = parseToolOverrides(overrides);
  const description = parsed[toolName]?.description?.trim();
  return description ? description : undefined;
}

export function mergeToolDescriptionOverride(
  overrides: unknown,
  toolName: string,
  override: McpToolOverride,
): McpToolOverrides {
  const parsed = parseToolOverrides(overrides);
  const next = { ...parsed };
  const description = override.description?.trim();
  if (!description) {
    delete next[toolName];
    return next;
  }
  next[toolName] = {
    ...override,
    description,
  };
  return next;
}
