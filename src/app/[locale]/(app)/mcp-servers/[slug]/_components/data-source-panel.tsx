"use client";

import { useState, useTransition } from "react";
import { Pencil } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { useRouter } from "@/i18n/navigation";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { McpTemplateParameter } from "@/lib/mcp/templates";
import { updateServerParametersAction } from "@/app/actions/mcp-templates";
import {
  ParamField,
  ParamValue,
  type CollectionOption,
  type CompletionModelOption,
  type EmbeddingModelOption,
} from "../../_components/param-fields";

type ParamEntry = [string, McpTemplateParameter];

/**
 * The server's data source (its Collections), shown as a compact header with an
 * Edit affordance — the slimmed-down remnant of the old Konfiguration panel now
 * that every tool's own settings live on its card. Editing opens a focused
 * dialog with just the collection picker(s); the save merges into the full
 * parameter set so tool settings are preserved.
 */
export function DataSourcePanel({
  serverSlug,
  templateId,
  parameterValues,
  dataSourceParams,
  collections,
  embeddingModels,
  completionModels,
}: {
  serverSlug: string;
  templateId: string;
  parameterValues: Record<string, unknown>;
  dataSourceParams: ParamEntry[];
  collections: CollectionOption[];
  embeddingModels: EmbeddingModelOption[];
  completionModels: CompletionModelOption[];
}) {
  const t = useTranslations("McpServers.toolSurface");
  const tCommon = useTranslations("Common");
  const [editing, setEditing] = useState(false);

  if (dataSourceParams.length === 0) return null;

  return (
    <div className="grid gap-3">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-base font-medium tracking-[-0.01em]">{t("dataSourceTitle")}</h2>
        <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
          <Pencil className="size-3" /> {tCommon("edit")}
        </Button>
      </div>
      <Card className="grid gap-3 px-4 py-3">
        {dataSourceParams.map(([key, decl]) => (
          <ParamValue
            key={key}
            templateId={templateId}
            paramKey={key}
            decl={decl}
            value={parameterValues[key]}
            collections={collections}
            embeddingModels={embeddingModels}
            completionModels={completionModels}
          />
        ))}
      </Card>

      {editing ? (
        <EditDataSourceDialog
          open={editing}
          onOpenChange={setEditing}
          serverSlug={serverSlug}
          templateId={templateId}
          parameterValues={parameterValues}
          dataSourceParams={dataSourceParams}
          collections={collections}
          embeddingModels={embeddingModels}
          completionModels={completionModels}
        />
      ) : null}
    </div>
  );
}

function EditDataSourceDialog({
  open,
  onOpenChange,
  serverSlug,
  templateId,
  parameterValues,
  dataSourceParams,
  collections,
  embeddingModels,
  completionModels,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  serverSlug: string;
  templateId: string;
  parameterValues: Record<string, unknown>;
  dataSourceParams: ParamEntry[];
  collections: CollectionOption[];
  embeddingModels: EmbeddingModelOption[];
  completionModels: CompletionModelOption[];
}) {
  const t = useTranslations("McpServers.toolSurface");
  const tCommon = useTranslations("Common");
  const router = useRouter();
  const [isSaving, startSaving] = useTransition();
  const [draft, setDraft] = useState<Record<string, unknown>>(() =>
    Object.fromEntries(dataSourceParams.map(([k]) => [k, parameterValues[k]])),
  );

  function save() {
    const next = { ...parameterValues, ...draft };
    startSaving(async () => {
      try {
        await updateServerParametersAction(serverSlug, { parameterValues: next });
        toast.success(t("savedToast"));
        router.refresh();
        onOpenChange(false);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("updateFailedToast"));
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(90vh,640px)] max-h-[90vh] flex-col gap-4 sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t("dataSourceDialogTitle")}</DialogTitle>
          <DialogDescription>{t("dataSourceDialogDescription")}</DialogDescription>
        </DialogHeader>
        <div className="grid min-h-0 flex-1 gap-4 overflow-hidden">
          {dataSourceParams.map(([key, decl]) => (
            <ParamField
              key={key}
              templateId={templateId}
              paramKey={key}
              decl={decl}
              value={draft[key]}
              collections={collections}
              embeddingModels={embeddingModels}
              completionModels={completionModels}
              fillAvailable
              onChange={(v) => setDraft((prev) => ({ ...prev, [key]: v }))}
            />
          ))}
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            onClick={() => onOpenChange(false)}
            disabled={isSaving}
          >
            {tCommon("cancel")}
          </Button>
          <Button type="button" onClick={save} disabled={isSaving}>
            {isSaving ? tCommon("saving") : tCommon("save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
