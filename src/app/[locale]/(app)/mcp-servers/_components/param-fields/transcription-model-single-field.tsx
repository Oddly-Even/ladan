"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";

import { Label } from "@/components/ui/label";
import { listTranscriptionModelsAction } from "@/app/actions/providers";
import { ModelSelect } from "../model-select";
import type { McpTemplateParameter } from "@/lib/mcp/templates";

/**
 * Picker for a `transcription_model_single` template param. Like the rerank
 * picker it self-fetches the model list via the server action (rather than
 * threading a new option list through every template-UI call site). Unlike
 * rerank, transcription is required, so the select has no "None" clear option.
 */
export function TranscriptionModelSingleField({
  paramKey,
  decl,
  value,
  onChange,
}: {
  paramKey: string;
  decl: Extract<McpTemplateParameter, { type: "transcription_model_single" }>;
  value: string;
  onChange: (id: string) => void;
}) {
  const t = useTranslations("McpServers.paramFields");
  const [options, setOptions] = useState<{ id: string; name: string }[]>([]);

  useEffect(() => {
    let active = true;
    listTranscriptionModelsAction()
      .then((rows) => {
        if (active) setOptions(rows.map((r) => ({ id: r.id, name: r.name })));
      })
      .catch(() => {
        // Leave empty — the field shows the "no models" hint.
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="grid min-w-0 gap-2">
      <Label htmlFor={paramKey}>
        {decl.label}
        {decl.required ? <span className="text-destructive"> *</span> : null}
      </Label>
      {decl.description ? (
        <p className="text-muted-foreground text-[11px]">{decl.description}</p>
      ) : null}
      {options.length === 0 ? (
        <p className="text-destructive text-[11px]">{t("noTranscriptionModels")}</p>
      ) : (
        <ModelSelect
          id={paramKey}
          value={value}
          options={options.map((o) => ({ id: o.id, label: o.name }))}
          placeholder={t("selectTranscriptionModel")}
          onChange={onChange}
        />
      )}
    </div>
  );
}
