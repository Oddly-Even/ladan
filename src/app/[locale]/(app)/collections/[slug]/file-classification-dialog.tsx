"use client";

import { useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SourceClassificationEditor } from "@/components/sources/source-classification";
import type { AuthorityTier } from "@/components/authority/tier-badge";
import type { SensitivityLevel } from "@/components/confidentiality/sensitivity-badge";
import { setFileAuthorityTierAction, setFileSensitivityAction } from "@/app/actions/uploaded-files";

/**
 * Per-file classification editor — uploaded files carry their own security
 * labels (unlike other source kinds, whose labels live on the data source and
 * are edited on the source detail page; files have no detail page). Writes go
 * through the file-scoped command layer and re-label the file's ingested
 * document, so the collection's derived classification follows immediately.
 */
export function FileClassificationDialog({
  collectionSlug,
  file,
  open,
  onOpenChange,
  onMutated,
}: {
  collectionSlug: string;
  file: { id: string; name: string; authorityTier: AuthorityTier; sensitivity: SensitivityLevel };
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onMutated: () => void;
}) {
  const t = useTranslations("Collections.sourceCatalog.classifyDialog");
  // Optimistic overrides applied on successful writes; props catch up when the
  // row refetches, at which point a stale-but-equal override is harmless.
  const [overrides, setOverrides] = useState<{
    tier?: AuthorityTier;
    level?: SensitivityLevel;
  }>({});
  const tier = overrides.tier ?? file.authorityTier;
  const level = overrides.level ?? file.sensitivity;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{file.name}</DialogDescription>
        </DialogHeader>
        <SourceClassificationEditor
          orientation="vertical"
          collectionSlug={collectionSlug}
          authorityTier={tier}
          sensitivity={level}
          setters={{
            setAuthorityTier: async (next) => {
              try {
                await setFileAuthorityTierAction(collectionSlug, file.id, next);
                setOverrides((o) => ({ ...o, tier: next }));
                toast.success(t("savedToast"));
              } catch (err) {
                toast.error(err instanceof Error ? err.message : t("saveFailedToast"));
              }
            },
            setSensitivity: async (next) => {
              try {
                await setFileSensitivityAction(collectionSlug, file.id, next);
                setOverrides((o) => ({ ...o, level: next }));
                toast.success(t("savedToast"));
              } catch (err) {
                toast.error(err instanceof Error ? err.message : t("saveFailedToast"));
              }
            },
          }}
          onSaved={onMutated}
        />
      </DialogContent>
    </Dialog>
  );
}
