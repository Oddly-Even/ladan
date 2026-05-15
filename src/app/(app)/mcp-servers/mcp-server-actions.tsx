"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { MoreHorizontal, Pencil, Trash2 } from "lucide-react";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  deleteMcpServerAction,
  updateMcpServerAction,
} from "@/app/actions/mcp-servers";

type Props = { slug: string; name: string; toolCount: number };

export function McpServerActions({ slug, name, toolCount }: Props) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [newName, setNewName] = useState(name);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  async function onSave(e: React.FormEvent) {
    e.preventDefault();
    if (newName === name) {
      setEditing(false);
      return;
    }
    setSubmitting(true);
    try {
      await updateMcpServerAction(slug, { name: newName });
      toast.success("MCP server updated");
      router.refresh();
      setEditing(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update");
    } finally {
      setSubmitting(false);
    }
  }

  async function onDelete() {
    setSubmitting(true);
    try {
      const result = await deleteMcpServerAction(slug);
      if (!result.found) {
        toast.message("MCP server was already gone.");
      } else {
        toast.success("MCP server deleted.");
      }
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to delete");
    } finally {
      setSubmitting(false);
      setConfirmingDelete(false);
    }
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button size="icon-sm" variant="ghost" aria-label="MCP server actions">
              <MoreHorizontal />
            </Button>
          }
        />
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={() => setEditing(true)}>
            <Pencil />
            Edit
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => setConfirmingDelete(true)}>
            <Trash2 />
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Edit MCP server</DialogTitle>
            <DialogDescription>
              The slug (<code>{slug}</code>) is immutable — eneo&apos;s MCP-server config and any
              external MCP clients point at the URL <code>/mcp/{slug}</code>, so renaming would
              break running integrations. To rotate the bearer token, delete and recreate the
              MCP server (tools cascade-delete; you&apos;ll need to re-attach them).
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={onSave} className="grid gap-4">
            <div className="grid gap-2">
              <Label htmlFor="name">Name</Label>
              <Input
                id="name"
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setEditing(false);
                  setNewName(name);
                }}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={submitting || !newName}>
                {submitting ? "Saving…" : "Save"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmingDelete} onOpenChange={setConfirmingDelete}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Delete this MCP server?</DialogTitle>
            <DialogDescription className="grid gap-2">
              <span>
                The MCP server <code>{slug}</code> will be removed, along with its{" "}
                <strong>{toolCount}</strong> attached tool(s) (FK cascade). The bearer token
                stops working immediately — any external client still pointed at this URL will
                see 401s on its next call.
              </span>
              <span>
                Collections referenced by the deleted tools are <em>not</em> touched.
              </span>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => setConfirmingDelete(false)}
              disabled={submitting}
            >
              Cancel
            </Button>
            <Button variant="destructive" onClick={onDelete} disabled={submitting}>
              {submitting ? "Deleting…" : "Delete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
