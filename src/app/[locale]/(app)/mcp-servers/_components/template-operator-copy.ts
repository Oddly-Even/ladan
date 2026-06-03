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
]);

const TEMPLATE_PARAMETER_COPY_IDS: Record<string, ReadonlySet<string>> = {
  knowledge: new Set([
    "collections",
    "result_ui",
    "rerank_model_id",
    "enable_deep_retrieve",
    "judge_model_id",
    "deep_retrieve_rerank_model_id",
    "enable_ask_user",
    "enable_file_upload",
    "file_completion_model_id",
  ]),
  "file-workbench": new Set([
    "pinned_collections",
    "enable_file_upload",
    "embedding_model_id",
    "completion_model_id",
    "file_ttl_hours",
    "max_files_per_session",
    "skip_session_check",
  ]),
  "audio-transcription": new Set([
    "pinned_collections",
    "enable_file_upload",
    "embedding_model_id",
    "completion_model_id",
    "transcription_model_id",
    "file_ttl_hours",
    "max_files_per_session",
    "skip_session_check",
  ]),
  grounding: new Set(["organization_name", "language", "timezone", "extra_context"]),
  "open-eplatform": new Set(["municipalityName", "collection"]),
};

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

export function getTemplateParameterOperatorCopy(
  t: TemplateParameterTranslator,
  templateId: string,
  paramKey: string,
  decl: McpTemplateParameter,
): ParameterOperatorCopy {
  if (!TEMPLATE_PARAMETER_COPY_IDS[templateId]?.has(paramKey)) {
    return { label: decl.label, description: decl.description };
  }

  const labelKey = `templates.${templateId}.parameters.${paramKey}.label`;
  const descriptionKey = `templates.${templateId}.parameters.${paramKey}.description`;
  return {
    label: t(labelKey),
    description: decl.description ? t(descriptionKey) : undefined,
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
