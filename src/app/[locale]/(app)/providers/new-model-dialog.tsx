"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { NewEmbeddingModelForm } from "./new-embedding-model-dialog";
import { NewCompletionModelForm } from "./new-completion-model-dialog";
import { NewRerankModelForm } from "./new-rerank-model-dialog";
import { NewTranscriptionModelForm } from "./new-transcription-model-dialog";

/**
 * Unified "Add model" entry point — single trigger that opens a dialog
 * with a tab switcher for embedding vs. chat models. Each tab hosts the
 * matching form body (extracted from their own files so the dialog stays
 * a thin shell around them).
 */
type ModelTab = "embedding" | "chat" | "rerank" | "transcription";

export function NewModelDialog({
  credentials,
  defaultTab = "embedding",
  variant = "default",
}: {
  credentials: { id: string; label: string; kind: string }[];
  /** Which tab the dialog opens on — lets a per-section empty-state button land on the right form. */
  defaultTab?: ModelTab;
  /** "outline" when rendered as an empty-state CTA next to the model sections. */
  variant?: "default" | "outline";
}) {
  const t = useTranslations("Providers.model");
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<ModelTab>(defaultTab);

  function close() {
    setOpen(false);
    // Reset to the default tab on next open so each invocation starts in a
    // predictable place. Delayed so the close animation can run first.
    setTimeout(() => setTab(defaultTab), 200);
  }

  return (
    <>
      <Button variant={variant} onClick={() => setOpen(true)} disabled={credentials.length === 0}>
        {t("addButton")}
      </Button>
      <Dialog open={open} onOpenChange={(o) => (o ? setOpen(o) : close())}>
        <DialogContent className="max-h-[calc(100dvh-4rem)] grid-rows-[auto_minmax(0,1fr)] sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("addTitle")}</DialogTitle>
            <DialogDescription>{t("addDescription")}</DialogDescription>
          </DialogHeader>
          {/* grid (not flex) so the active panel fills the remaining height and
              each form can pin its own footer while the fields scroll. */}
          <Tabs
            value={tab}
            onValueChange={(v) => setTab(v as ModelTab)}
            className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)]"
          >
            <TabsList>
              <TabsTrigger value="embedding">{t("tabEmbedding")}</TabsTrigger>
              <TabsTrigger value="chat">{t("tabChat")}</TabsTrigger>
              <TabsTrigger value="rerank">{t("tabRerank")}</TabsTrigger>
              <TabsTrigger value="transcription">{t("tabTranscription")}</TabsTrigger>
            </TabsList>
            <TabsContent value="embedding" className="min-h-0 pt-2">
              <NewEmbeddingModelForm credentials={credentials} onSuccess={close} onCancel={close} />
            </TabsContent>
            <TabsContent value="chat" className="min-h-0 pt-2">
              <NewCompletionModelForm
                credentials={credentials}
                onSuccess={close}
                onCancel={close}
              />
            </TabsContent>
            <TabsContent value="rerank" className="min-h-0 pt-2">
              <NewRerankModelForm credentials={credentials} onSuccess={close} onCancel={close} />
            </TabsContent>
            <TabsContent value="transcription" className="min-h-0 pt-2">
              <NewTranscriptionModelForm
                credentials={credentials}
                onSuccess={close}
                onCancel={close}
              />
            </TabsContent>
          </Tabs>
        </DialogContent>
      </Dialog>
    </>
  );
}
