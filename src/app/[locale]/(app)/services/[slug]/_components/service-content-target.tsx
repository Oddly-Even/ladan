"use client";

import { useState } from "react";
import { Library, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { setServiceContentDefaultAction } from "@/app/actions/services";
import { useRouter } from "@/i18n/navigation";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export type ServiceContentTarget = {
  collectionId: string;
  name: string;
  contentDefault: boolean;
};

/**
 * Progressive disclosure for the authoring destination. Retrieval has no
 * primary space; this control only persists where new content is preselected.
 */
export function ServiceContentTargetControl({
  service,
  spaces,
  onTargetChange,
  showSingle = false,
}: {
  service: string;
  spaces: ServiceContentTarget[];
  onTargetChange?: (collectionId: string) => void;
  /** Keep the destination summary visible when there is nothing to choose. */
  showSingle?: boolean;
}) {
  const t = useTranslations("Services.contentTarget");
  const router = useRouter();
  const defaultId =
    spaces.find((space) => space.contentDefault)?.collectionId ?? spaces[0]?.collectionId ?? "";
  const [selection, setSelection] = useState({ baseId: defaultId, selectedId: defaultId });
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);

  if (spaces.length === 0 || (spaces.length === 1 && !showSingle)) return null;
  const selectedId = selection.baseId === defaultId ? selection.selectedId : defaultId;
  const selected = spaces.find((space) => space.collectionId === selectedId) ?? spaces[0]!;

  async function changeTarget(collectionId: string) {
    if (!collectionId || collectionId === selectedId) {
      setEditing(false);
      return;
    }
    setSelection({ baseId: defaultId, selectedId: collectionId });
    onTargetChange?.(collectionId);
    setSaving(true);
    try {
      await setServiceContentDefaultAction(service, { collectionId });
      toast.success(t("updated"));
      setEditing(false);
      router.refresh();
    } catch (error) {
      setSelection({ baseId: defaultId, selectedId: defaultId });
      onTargetChange?.(defaultId);
      toast.error(error instanceof Error ? error.message : t("errorFallback"));
      router.refresh();
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="border-border-subtle bg-surface-2/35 flex min-h-10 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border px-3.5 py-2">
      <span className="text-muted-foreground inline-flex min-w-0 items-center gap-2 text-[12px]">
        <Library className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
        <span className="truncate">{t("summary", { name: selected.name })}</span>
      </span>
      {spaces.length === 1 ? null : editing ? (
        <Select
          value={selected.collectionId}
          onValueChange={(value) => void changeTarget(value ?? "")}
          disabled={saving}
        >
          <SelectTrigger
            size="sm"
            aria-label={t("selectLabel")}
            className="w-full min-w-48 sm:w-64"
          >
            <SelectValue>
              {(value) => spaces.find((space) => space.collectionId === value)?.name}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {spaces.map((space) => (
              <SelectItem key={space.collectionId} value={space.collectionId}>
                {space.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <button
          type="button"
          className="text-foreground/80 hover:text-foreground text-[12px] font-medium underline underline-offset-4"
          onClick={() => setEditing(true)}
        >
          {t("change")}
        </button>
      )}
      {saving ? (
        <Loader2 className="text-muted-foreground size-3.5 animate-spin" aria-hidden />
      ) : null}
    </div>
  );
}
