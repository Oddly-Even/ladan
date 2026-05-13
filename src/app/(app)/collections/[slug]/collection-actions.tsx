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
import { deleteCollectionAction } from "@/app/actions/collections";
import { EditCollectionDialog } from "./edit-collection-dialog";

type Props = { slug: string; name: string };

export function CollectionActions({ slug, name }: Props) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  async function onConfirmDelete() {
    setDeleting(true);
    try {
      const result = await deleteCollectionAction(slug);
      if (!result.found) {
        toast.message("Collection was already gone.");
      } else {
        toast.success("Collection deleted.");
      }
      router.replace("/");
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to delete collection");
    } finally {
      setDeleting(false);
      setConfirmingDelete(false);
    }
  }

  return (
    <div className="flex items-center gap-1">
      <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
        Edit
      </Button>
      <Button
        size="sm"
        variant="ghost"
        className="text-destructive"
        onClick={() => setConfirmingDelete(true)}
      >
        Delete
      </Button>

      <EditCollectionDialog
        slug={slug}
        initialName={name}
        open={editing}
        onOpenChange={setEditing}
      />

      <Dialog open={confirmingDelete} onOpenChange={setConfirmingDelete}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Delete this collection?</DialogTitle>
            <DialogDescription className="grid gap-2">
              <span>
                The Collection <code>{slug}</code> will be removed. Sources linked to it are not
                deleted — they stay alive for any other Collection that references them.
              </span>
              <span className="text-destructive">
                Any MCP-server tools whose <code>config.collectionId</code> points here will
                start returning empty results on their next call. Update those tools (or remove
                them) to keep the MCP endpoint useful.
              </span>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirmingDelete(false)} disabled={deleting}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={onConfirmDelete} disabled={deleting}>
              {deleting ? "Deleting…" : "Delete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
