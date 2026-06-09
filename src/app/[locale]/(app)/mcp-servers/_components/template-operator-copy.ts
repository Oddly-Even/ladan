import type { useTranslations } from "next-intl";

import type { McpTemplateParameter } from "@/lib/mcp/templates";

type TemplateParameterTranslator = ReturnType<
  typeof useTranslations<"McpServers.templateParameters">
>;
type TemplateTranslator = ReturnType<typeof useTranslations<"McpServers.templatePicker">>;

export type TemplateOperatorCopy = {
  name: string;
  description: string;
};

type ParameterOperatorCopy = {
  label: string;
  description?: string;
};

const TEMPLATE_OPERATOR_COPY_IDS = new Set([
  "knowledge",
  "file-workbench",
  "audio-transcription",
  "grounding",
  "open-eplatform",
  "apps-demo",
  "management",
  "feeds",
]);

export function getTemplateOperatorCopy(
  t: TemplateTranslator,
  template: { id: string; name: string; description: string },
): TemplateOperatorCopy {
  if (!TEMPLATE_OPERATOR_COPY_IDS.has(template.id)) {
    return { name: template.name, description: template.description };
  }

  return {
    name: t(`templates.${template.id}.name`),
    description: t(`templates.${template.id}.description`),
  };
}

// Localize a parameter's label/description by catalog lookup, falling back to
// the template's raw (English) copy when no key exists. Keyed off `t.has` rather
// than a hand-maintained allowlist so a newly added catalog entry is picked up
// automatically — there is no third place to forget when adding a parameter.
export function getTemplateParameterOperatorCopy(
  t: TemplateParameterTranslator,
  templateId: string,
  paramKey: string,
  decl: McpTemplateParameter,
): ParameterOperatorCopy {
  const labelKey = `templates.${templateId}.parameters.${paramKey}.label`;
  const descriptionKey = `templates.${templateId}.parameters.${paramKey}.description`;
  return {
    label: t.has(labelKey) ? t(labelKey) : decl.label,
    description: decl.description
      ? t.has(descriptionKey)
        ? t(descriptionKey)
        : decl.description
      : undefined,
  };
}

export function withTemplateParameterOperatorCopy<T extends McpTemplateParameter>(
  t: TemplateParameterTranslator,
  templateId: string,
  paramKey: string,
  decl: T,
): T {
  const copy = getTemplateParameterOperatorCopy(t, templateId, paramKey, decl);
  return { ...decl, label: copy.label, description: copy.description } as T;
}
