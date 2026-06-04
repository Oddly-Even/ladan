/**
 * Enrich a materialized `TemplateToolDef` into the serializable display shape
 * the operator-UI tool cards render — title (localized), description (with an
 * optional override applied), wire name, kind, params, annotations.
 *
 * Single source for this mapping so the detail page (server component, with the
 * server's tool overrides) and the create wizard (via `toUi`, no overrides yet)
 * produce identical card data and can't drift.
 */
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import type { AppLocale } from "@/i18n/routing";
import type { ToolParamMeta } from "@/lib/mcp/tools/tool-metadata";
import { TOOL_KIND_METADATA } from "@/lib/mcp/tools/tool-metadata";
import { descriptionOverrideFor } from "@/lib/mcp/tool-overrides";
import { defaultToolTitle } from "@/lib/mcp/i18n/tool-titles";
import {
  resolveToolDescriptionOverridePolicy,
  toolNameForTemplateTool,
  type ResolvedToolDescriptionOverridePolicy,
  type TemplateToolDef,
} from "@/lib/mcp/templates";

/** Per-tool display info rendered by the capability cards. */
export type CapabilityToolView = {
  name: string;
  kind: string;
  title: string;
  description: string | null;
  defaultDescription: string | null;
  hasDescriptionOverride: boolean;
  descriptionPolicy: ResolvedToolDescriptionOverridePolicy;
  annotations: ToolAnnotations | null;
  params: ToolParamMeta[];
};

export function enrichToolView(
  def: TemplateToolDef,
  opts: {
    locale: AppLocale;
    /** The server's saved overrides — only the detail page has these. */
    toolOverrides?: unknown;
    /** Whether the tool is currently exposed (overrides apply only when active). */
    active?: boolean;
  },
): CapabilityToolView {
  const meta = TOOL_KIND_METADATA[def.kind];
  const name = toolNameForTemplateTool(def);
  const active = opts.active ?? false;
  const override = descriptionOverrideFor(opts.toolOverrides, name);
  const policy = resolveToolDescriptionOverridePolicy(def);
  const defaultDescription = def.description ?? meta?.defaultDescription ?? null;
  return {
    name,
    kind: def.kind,
    title: def.title ?? defaultToolTitle(def.kind, opts.locale) ?? def.kind,
    description: (active && policy.enabled ? override : undefined) ?? defaultDescription,
    defaultDescription,
    hasDescriptionOverride: Boolean(active && policy.enabled && override),
    descriptionPolicy: policy,
    annotations: meta?.defaultAnnotations ?? null,
    params: meta?.params ?? [],
  };
}
