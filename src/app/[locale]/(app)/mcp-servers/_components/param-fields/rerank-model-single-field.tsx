"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { Label } from "@/components/ui/label";
import { listRerankModelsAction } from "@/app/actions/providers";
import { ModelSelect } from "../model-select";
import type { McpTemplateParameter } from "@/lib/mcp/templates";

/**
 * Picker for a `rerank_model_single` template param. Unlike the embedding /
 * completion pickers (whose options are prop-threaded from the page), this one
 * self-fetches the rerank model list via the server action — reranking is a
 * single optional param, so a self-contained field avoids threading a new
 * option list through every template-UI call site.
 */
export function RerankModelSingleField({
  paramKey,
  decl,
  value,
  onChange,
}: {
  paramKey: string;
  decl: Extract<McpTemplateParameter, { type: "rerank_model_single" }>;
  value: string;
  onChange: (id: string) => void;
}) {
  const t = useTranslations("McpServers.paramFields");
  const [options, setOptions] = useState<{ id: string; name: string }[]>([]);
  // Start in a loading state so the field doesn't flash the red "no models"
  // hint before the self-fetch resolves (visible when this renders inside a
  // popover that mounts on open).
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    listRerankModelsAction()
      .then((rows) => {
        if (active) setOptions(rows.map((r) => ({ id: r.id, name: r.name })));
      })
      .catch(() => {
        // Leave empty — the field shows the "no models" hint.
      })
      .finally(() => {
        if (active) setLoading(false);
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
      {loading ? (
        // Match the SelectTrigger's box (border + h-8) so the field doesn't grow
        // when the async list resolves and swaps the spinner for the dropdown.
        <div className="border-input text-muted-foreground flex h-8 w-full items-center gap-1.5 rounded-lg border px-2.5 text-sm">
          <Loader2 className="size-3.5 animate-spin" />
          {t("loadingModels")}
        </div>
      ) : options.length === 0 ? (
        <p className="text-destructive text-[11px]">{t("noRerankModels")}</p>
      ) : (
        <ModelSelect
          id={paramKey}
          value={value}
          options={options.map((o) => ({ id: o.id, label: o.name }))}
          placeholder={t("selectRerankModel")}
          clearLabel={t("rerankNone")}
          onChange={onChange}
        />
      )}
    </div>
  );
}
