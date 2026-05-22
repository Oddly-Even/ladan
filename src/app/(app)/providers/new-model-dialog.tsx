"use client";

import { useState } from "react";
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

/**
 * Unified "Add model" entry point — single trigger that opens a dialog
 * with a tab switcher for embedding vs. chat models. Each tab hosts the
 * matching form body (extracted from their own files so the dialog stays
 * a thin shell around them).
 */
export function NewModelDialog({
  credentials,
  defaultCredentialId,
  triggerSize = "default",
}: {
  credentials: { id: string; label: string; kind: string }[];
  defaultCredentialId?: string;
  triggerSize?: "default" | "sm";
}) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"embedding" | "chat">("embedding");

  function close() {
    setOpen(false);
    // Reset to embedding on next open so each invocation starts in a
    // predictable place. Delayed so the close animation can run first.
    setTimeout(() => setTab("embedding"), 200);
  }

  return (
    <>
      <Button
        size={triggerSize === "sm" ? "sm" : "default"}
        variant={triggerSize === "sm" ? "outline" : "default"}
        onClick={() => setOpen(true)}
        disabled={credentials.length === 0}
      >
        + Add model
      </Button>
      <Dialog open={open} onOpenChange={(o) => (o ? setOpen(o) : close())}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Add model</DialogTitle>
            <DialogDescription>
              Register an embedding model (used by Collections + file ingestion) or a chat model
              (used by file-workbench&apos;s qa &amp; summarize) under this provider.
            </DialogDescription>
          </DialogHeader>
          <Tabs value={tab} onValueChange={(v) => setTab(v as "embedding" | "chat")}>
            <TabsList>
              <TabsTrigger value="embedding">Embedding</TabsTrigger>
              <TabsTrigger value="chat">Chat</TabsTrigger>
            </TabsList>
            <TabsContent value="embedding" className="pt-2">
              <NewEmbeddingModelForm
                credentials={credentials}
                defaultCredentialId={defaultCredentialId}
                onSuccess={close}
                onCancel={close}
              />
            </TabsContent>
            <TabsContent value="chat" className="pt-2">
              <NewCompletionModelForm
                credentials={credentials}
                defaultCredentialId={defaultCredentialId}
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
