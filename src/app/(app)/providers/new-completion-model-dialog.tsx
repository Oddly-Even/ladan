"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createCompletionModelAction } from "@/app/actions/providers";

/**
 * Register a chat/completion model under an existing provider credential.
 * Mirrors `NewEmbeddingModelDialog` but with a much smaller surface —
 * completion models don't have chunking config or prefixes.
 */
export function NewCompletionModelDialog({
  credentials,
  defaultCredentialId,
  triggerSize = "default",
}: {
  credentials: { id: string; label: string; kind: string }[];
  defaultCredentialId?: string;
  triggerSize?: "default" | "sm";
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [providerCredentialId, setProviderCredentialId] = useState(defaultCredentialId ?? "");
  const [modelName, setModelName] = useState("");
  const [submitting, setSubmitting] = useState(false);

  function close() {
    setOpen(false);
    setTimeout(() => {
      setName("");
      setProviderCredentialId(defaultCredentialId ?? "");
      setModelName("");
    }, 200);
  }

  const lockedCredential = defaultCredentialId
    ? credentials.find((c) => c.id === defaultCredentialId)
    : null;

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      await createCompletionModelAction({ name, providerCredentialId, modelName });
      toast.success("Chat model registered");
      router.refresh();
      close();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to register model");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <Button
        size={triggerSize === "sm" ? "sm" : "default"}
        variant={triggerSize === "sm" ? "outline" : "default"}
        onClick={() => setOpen(true)}
        disabled={credentials.length === 0}
      >
        + Add chat model
      </Button>
      <Dialog open={open} onOpenChange={(o) => (o ? setOpen(true) : close())}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Register chat model</DialogTitle>
            <DialogDescription>
              A chat/completion model pins a wire-level model id under a provider credential. Tools
              like file-workbench&apos;s <code className="font-mono">qa</code> /{" "}
              <code className="font-mono">summarize</code> reference these rows.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={onSubmit} className="grid gap-4">
            {lockedCredential ? (
              <div className="text-muted-foreground text-[12px]">
                Adding under <span className="font-mono">{lockedCredential.label}</span> (
                <span className="font-mono">{lockedCredential.kind}</span>).
              </div>
            ) : (
              <div className="grid gap-2">
                <Label htmlFor="cm-cred">Provider credential</Label>
                <select
                  id="cm-cred"
                  required
                  value={providerCredentialId}
                  onChange={(e) => setProviderCredentialId(e.target.value)}
                  className="border-border bg-background h-9 rounded-md border px-3 text-sm"
                >
                  <option value="">Select…</option>
                  {credentials.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label} ({c.kind})
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="grid gap-2">
              <Label htmlFor="cm-name">Display name</Label>
              <Input
                id="cm-name"
                required
                placeholder="GPT-4o mini (default)"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <p className="text-muted-foreground text-[11px]">
                Operator-facing label. Shown in the template parameter dropdown.
              </p>
            </div>

            <div className="grid gap-2">
              <Label htmlFor="cm-model">Wire model id</Label>
              <Input
                id="cm-model"
                required
                placeholder="gpt-4o-mini"
                value={modelName}
                onChange={(e) => setModelName(e.target.value)}
              />
              <p className="text-muted-foreground text-[11px]">
                The exact model name the provider expects, e.g.{" "}
                <code className="font-mono">gpt-4o-mini</code>,{" "}
                <code className="font-mono">claude-3-5-sonnet-latest</code>, or any
                openai-compatible model id.
              </p>
            </div>

            <DialogFooter>
              <Button type="button" variant="ghost" onClick={close}>
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={submitting || !name || !modelName || !providerCredentialId}
              >
                {submitting ? "Registering…" : "Register"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
