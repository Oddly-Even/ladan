"use client";

import { useTranslations } from "next-intl";

import type { MunicipalityClient } from "@/lib/crawler/open-eplatform/municipalities.client";
import type { McpTemplateParameter } from "@/lib/mcp/templates";
import { withTemplateParameterOperatorCopy } from "../template-operator-copy";
import { useModelAvailability, deepRetrieveGate } from "../use-model-availability";
import { BooleanField } from "./boolean-field";
import { CollectionListField } from "./collection-list-field";
import { CollectionSingleField } from "./collection-single-field";
import { ModelSelectField } from "./model-select-field";
import { MunicipalityField } from "./municipality-field";
import { NumberField } from "./number-field";
import { RerankModelSingleField } from "./rerank-model-single-field";
import { TranscriptionModelSingleField } from "./transcription-model-single-field";
import { StringField } from "./string-field";
import type { CollectionOption, CompletionModelOption, EmbeddingModelOption } from "./types";

/**
 * Single editor for any template parameter, keyed on `decl.type`. Shared by the
 * create wizard (`template-picker-dialog`) and the edit panel
 * (`template-config-panel`) so a new parameter type renders in both flows from
 * one place. `fillAvailable` is honoured by the collection list (edit dialog
 * fills the panel height); `onMunicipalityPick` lets the create flow auto-fill
 * the collection source from the picked municipality.
 */
export function ParamField({
  templateId,
  paramKey,
  decl,
  value,
  collections,
  embeddingModels,
  completionModels,
  fillAvailable = false,
  onChange,
  onMunicipalityPick,
}: {
  templateId: string;
  paramKey: string;
  decl: McpTemplateParameter;
  value: unknown;
  collections: CollectionOption[];
  embeddingModels: EmbeddingModelOption[];
  completionModels: CompletionModelOption[];
  fillAvailable?: boolean;
  onChange: (next: unknown) => void;
  onMunicipalityPick?: (municipality: MunicipalityClient) => void;
}) {
  const tParameter = useTranslations("McpServers.templateParameters");
  const tFields = useTranslations("McpServers.paramFields");
  const operatorDecl = withTemplateParameterOperatorCopy(tParameter, templateId, paramKey, decl);
  const isDeepRetrieveToggle =
    operatorDecl.type === "boolean" && paramKey === "enable_deep_retrieve";
  const availability = useModelAvailability(isDeepRetrieveToggle);

  switch (operatorDecl.type) {
    case "collection_list":
      return (
        <CollectionListField
          paramKey={paramKey}
          decl={operatorDecl}
          value={Array.isArray(value) ? (value as string[]) : []}
          collections={collections}
          fillAvailable={fillAvailable}
          onChange={onChange}
        />
      );
    case "collection_single":
      return (
        <CollectionSingleField
          paramKey={paramKey}
          decl={operatorDecl}
          value={typeof value === "string" ? value : null}
          collections={collections}
          onChange={onChange}
        />
      );
    case "embedding_model_single":
      return (
        <ModelSelectField
          paramKey={paramKey}
          decl={operatorDecl}
          value={typeof value === "string" ? value : ""}
          options={embeddingModels.map((m) => ({ id: m.id, label: `${m.name} (${m.dim}d)` }))}
          emptyMessage={tFields("noEmbeddingModels")}
          placeholder={tFields("selectEmbeddingModel")}
          onChange={onChange}
        />
      );
    case "completion_model_single":
      return (
        <ModelSelectField
          paramKey={paramKey}
          decl={operatorDecl}
          value={typeof value === "string" ? value : ""}
          options={completionModels.map((m) => ({ id: m.id, label: m.name }))}
          emptyMessage={tFields("noCompletionModels")}
          placeholder={tFields("selectCompletionModel")}
          onChange={onChange}
        />
      );
    case "rerank_model_single":
      return (
        <RerankModelSingleField
          paramKey={paramKey}
          decl={operatorDecl}
          value={typeof value === "string" ? value : ""}
          onChange={onChange}
        />
      );
    case "transcription_model_single":
      return (
        <TranscriptionModelSingleField
          paramKey={paramKey}
          decl={operatorDecl}
          value={typeof value === "string" ? value : ""}
          onChange={onChange}
        />
      );
    case "string":
      return (
        <StringField
          paramKey={paramKey}
          decl={operatorDecl}
          value={typeof value === "string" ? value : (operatorDecl.defaultValue ?? "")}
          onChange={onChange}
        />
      );
    case "number":
      return (
        <NumberField
          paramKey={paramKey}
          decl={operatorDecl}
          value={typeof value === "number" ? value : undefined}
          onChange={onChange}
        />
      );
    case "municipality":
      return (
        <MunicipalityField
          paramKey={paramKey}
          decl={operatorDecl}
          value={typeof value === "string" ? value : ""}
          onChange={onChange}
          onPick={onMunicipalityPick}
        />
      );
    case "boolean": {
      // deep_retrieve needs both a judge (completion) model and a rerank
      // model — block enabling it until both are registered.
      const gate = deepRetrieveGate(isDeepRetrieveToggle, availability);
      const hint =
        gate.reason === "completion"
          ? tParameter("deepRetrieveNeedsModel")
          : gate.reason === "rerank"
            ? tParameter("deepRetrieveNeedsRerank")
            : undefined;
      return (
        <BooleanField
          paramKey={paramKey}
          decl={operatorDecl}
          value={typeof value === "boolean" ? value : (operatorDecl.defaultValue ?? false)}
          onChange={onChange}
          disabled={gate.disabled}
          disabledHint={hint}
        />
      );
    }
    // Future: secret
    default:
      return (
        <p className="text-destructive text-[12px]">
          {tFields("unsupportedType", { type: (decl as { type: string }).type })}
        </p>
      );
  }
}
