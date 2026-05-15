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
import { updateCollectionAction } from "@/app/actions/collections";

type Props = {
  slug: string;
  initialName: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

export function EditCollectionDialog({ slug, initialName, open, onOpenChange }: Props) {
  const router = useRouter();
  const [name, setName] = useState(initialName);
  const [submitting, setSubmitting] = useState(false);

  function close() {
    onOpenChange(false);
    setTimeout(() => setName(initialName), 200);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (name === initialName) {
      toast.info("Nothing changed");
      close();
      return;
    }
    setSubmitting(true);
    try {
      await updateCollectionAction(slug, { name });
      toast.success("Collection updated");
      router.refresh();
      close();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update collection");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => (o ? onOpenChange(o) : close())}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Edit collection</DialogTitle>
          <DialogDescription>
            The slug (<code>{slug}</code>) is immutable — it&apos;s referenced by MCP-server tool
            configs and may be cited in eneo&apos;s MCP-server URL. Embedding model is similarly
            pinned; a future Phase will add an in-platform re-embed migration.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="grid gap-4">
          <div className="grid gap-2">
            <Label htmlFor="name">Name</Label>
            <Input
              id="name"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting || !name}>
              {submitting ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
