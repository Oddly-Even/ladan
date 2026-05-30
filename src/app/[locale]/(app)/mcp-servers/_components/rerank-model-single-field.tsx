"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";

import { Label } from "@/components/ui/label";
import { listRerankModelsAction } from "@/app/actions/providers";
import type { McpTemplateParameter } from "@/lib/mcp/templates/types";

/**
 * Picker for a `rerank_model_single` template param. Unlike the embedding /
 * completion pickers (whose options are prop-threaded from the page), this
 * one self-fetches the rerank model list via the server action — reranking
 * is a single optional param, so a self-contained field avoids threading a
 * new option list through ~30 call sites in the template UI.
 */
export function RerankModelSingleField({
  decl,
  value,
  onChange,
}: {
  decl: Extract<McpTemplateParameter, { type: "rerank_model_single" }>;
  value: string;
  onChange: (id: string) => void;
}) {
  const t = useTranslations("McpServers.templatePicker.params");
  const [options, setOptions] = useState<{ id: string; name: string }[]>([]);

  useEffect(() => {
    let active = true;
    listRerankModelsAction()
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
    <div className="grid gap-2">
      <Label htmlFor={`param-${decl.label}`}>
        {decl.label}
        {decl.required ? <span className="text-destructive"> *</span> : null}
      </Label>
      {decl.description ? (
        <p className="text-muted-foreground text-[11px]">{decl.description}</p>
      ) : null}
      {options.length === 0 ? (
        <p className="text-muted-foreground text-[11px]">{t("noRerankModels")}</p>
      ) : (
        <select
          id={`param-${decl.label}`}
          required={decl.required ?? false}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="border-border bg-background h-9 w-full min-w-0 rounded-md border px-3 text-sm"
        >
          <option value="">{t("selectRerankModel")}</option>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}
