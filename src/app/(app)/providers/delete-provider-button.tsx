"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { deleteProviderCredentialAction } from "@/app/actions/providers";

/**
 * Delete-provider control shown in the provider card header. Disabled with
 * an explanatory tooltip while any embedding or chat model is still
 * registered under the credential — the FK on those tables has no cascade,
 * so deletion is only safe once the models are gone.
 */
export function DeleteProviderButton({
  id,
  label,
  embeddingModelCount,
  completionModelCount,
}: {
  id: string;
  label: string;
  embeddingModelCount: number;
  completionModelCount: number;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [, startTransition] = useTransition();

  const parts: string[] = [];
  if (embeddingModelCount > 0)
    parts.push(`${embeddingModelCount} embedding model${embeddingModelCount === 1 ? "" : "s"}`);
  if (completionModelCount > 0)
    parts.push(`${completionModelCount} chat model${completionModelCount === 1 ? "" : "s"}`);
  const inUse = parts.length > 0;
  const title = inUse
    ? `Has ${parts.join(" and ")} registered — delete those first.`
    : "Delete provider credential";

  function onClick() {
    if (busy || inUse) return;
    if (!confirm(`Delete provider "${label}"? This cannot be undone.`)) return;
    setBusy(true);
    startTransition(async () => {
      try {
        await deleteProviderCredentialAction(id);
        toast.success("Provider removed");
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Failed to delete");
      } finally {
        setBusy(false);
      }
    });
  }

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={title}
      title={title}
      onClick={onClick}
      disabled={busy || inUse}
    >
      <Trash2 className="size-4" />
    </Button>
  );
}
