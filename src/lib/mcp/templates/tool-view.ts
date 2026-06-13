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
import { TOOL_KIND_METADATA, paramsFromZodShape } from "@/lib/mcp/tools/tool-metadata";
import { MANAGEMENT_OPS_BY_NAME } from "@/lib/mcp/tools/management/registry";
import { OPENWEBUI_OPS_BY_NAME } from "@/lib/openwebui/ops";
import { descriptionOverrideFor } from "@/lib/mcp/tool-overrides";
import { defaultToolTitle } from "@/lib/mcp/i18n/tool-titles";
import {
  resolveToolDescriptionOverridePolicy,
  toolNameForTemplateTool,
  type ResolvedToolDescriptionOverridePolicy,
  type TemplateToolDef,
} from "@/lib/mcp/templates";

/** Card display data sourced from a per-op tool definition (management/openwebui). */
type OpView = {
  title: string;
  description: string;
  annotations: ToolAnnotations;
  params: ToolParamMeta[];
};

/**
 * One `kind` (`management_op` / `openwebui_op`) backs hundreds of operations, so
 * their title/description/annotations/params live on the per-op registry entry,
 * not in the kind-keyed `TOOL_KIND_METADATA`. Resolve them from the op the def
 * points at; null for every non-op kind (which uses the kind catalog).
 */
function opViewFor(def: TemplateToolDef): OpView | null {
  if (def.kind === "management_op") {
    const op = MANAGEMENT_OPS_BY_NAME.get(def.op);
    if (!op) return null;
    return {
      title: op.title,
      description: op.description,
      annotations: {
        readOnlyHint: op.readOnly,
        destructiveHint: op.destructive ?? false,
        idempotentHint: op.readOnly,
        openWorldHint: false,
      },
      params: paramsFromZodShape(op.inputSchema),
    };
  }
  if (def.kind === "openwebui_op") {
    const op = OPENWEBUI_OPS_BY_NAME.get(def.op);
    if (!op) return null;
    return {
      title: op.title,
      description: op.description,
      annotations: {
        readOnlyHint: op.readOnly,
        destructiveHint: op.destructiveHint ?? false,
        idempotentHint: op.readOnly,
        openWorldHint: true,
      },
      params: paramsFromZodShape(op.inputSchema),
    };
  }
  return null;
}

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
  const opView = opViewFor(def);
  const name = toolNameForTemplateTool(def);
  const active = opts.active ?? false;
  const override = descriptionOverrideFor(opts.toolOverrides, name);
  const policy = resolveToolDescriptionOverridePolicy(def);
  const defaultDescription =
    def.description ?? opView?.description ?? meta?.defaultDescription ?? null;
  return {
    name,
    kind: def.kind,
    title: def.title ?? opView?.title ?? defaultToolTitle(def.kind, opts.locale) ?? def.kind,
    description: (active && policy.enabled ? override : undefined) ?? defaultDescription,
    defaultDescription,
    hasDescriptionOverride: Boolean(active && policy.enabled && override),
    descriptionPolicy: policy,
    annotations: opView?.annotations ?? meta?.defaultAnnotations ?? null,
    params: opView?.params ?? meta?.params ?? [],
  };
}
