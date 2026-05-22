"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createCompletionModelAction } from "@/app/actions/providers";

/**
 * Form body for registering a new chat/completion model.
 *
 * Owns its own state but not the surrounding Dialog/Button — the parent
 * (NewModelDialog) handles open/close + the trigger.
 */
export function NewCompletionModelForm({
  credentials,
  defaultCredentialId,
  onSuccess,
  onCancel,
}: {
  credentials: { id: string; label: string; kind: string }[];
  defaultCredentialId?: string;
  onSuccess: () => void;
  onCancel: () => void;
}) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [providerCredentialId, setProviderCredentialId] = useState(defaultCredentialId ?? "");
  const [modelName, setModelName] = useState("");
  const [submitting, setSubmitting] = useState(false);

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
      onSuccess();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to register model");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-4">
      {lockedCredential ? (
        <div className="grid gap-1">
          <Label className="text-muted-foreground text-xs">Credential</Label>
          <div className="border-border bg-muted/30 rounded-md border px-2.5 py-1.5 text-sm">
            {lockedCredential.label}{" "}
            <span className="text-muted-foreground">· {lockedCredential.kind}</span>
          </div>
        </div>
      ) : (
        <div className="grid gap-2">
          <Label htmlFor="cm-cred">Credential</Label>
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
          <code className="font-mono">claude-3-5-sonnet-latest</code>, or any openai-compatible
          model id.
        </p>
      </div>

      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={submitting || !name || !modelName || !providerCredentialId}>
          {submitting ? "Registering…" : "Register"}
        </Button>
      </div>
    </form>
  );
}
