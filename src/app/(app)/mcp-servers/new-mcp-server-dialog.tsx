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
import { createMcpServerAction } from "@/app/actions/mcp-servers";

/**
 * Create-MCP flow. On success we drop the cleartext bearer into
 * sessionStorage keyed by slug and redirect to the dedicated server page,
 * where the `BearerRevealBanner` reads it once and clears the key. The
 * bearer never travels via URL or server logs — same-tab handoff only.
 *
 * The old in-modal reveal screen is intentionally gone: the next page is
 * the canonical place to surface "your server is live, here's the bearer,
 * now attach a Collection".
 */
export function NewMcpServerDialog() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [slug, setSlug] = useState("");
  const [name, setName] = useState("");
  const [submitting, setSubmitting] = useState(false);

  function close() {
    setOpen(false);
    setTimeout(() => {
      setSlug("");
      setName("");
    }, 200);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const created = await createMcpServerAction({ slug, name });
      if (typeof window !== "undefined") {
        window.sessionStorage.setItem(
          `mcp-bearer:${created.slug}`,
          created.mcpBearerToken,
        );
      }
      setOpen(false);
      router.push(`/mcp-servers/${created.slug}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create MCP server");
      setSubmitting(false);
    }
  }

  return (
    <>
      <Button onClick={() => setOpen(true)}>+ New MCP server</Button>
      <Dialog open={open} onOpenChange={(o) => (o ? setOpen(o) : close())}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>New MCP server</DialogTitle>
            <DialogDescription>
              The slug becomes part of the MCP URL (<code>/mcp/{`{slug}`}</code>) and can't be
              changed later. After creation you'll land on the server's page to attach a
              Collection — and the bearer is shown there exactly once.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={onSubmit} className="grid gap-4">
            <div className="grid gap-2">
              <Label htmlFor="slug">Slug</Label>
              <Input
                id="slug"
                required
                pattern="^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$"
                placeholder="sundsvall-public"
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="name">Name</Label>
              <Input
                id="name"
                required
                placeholder="Sundsvall public MCP"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={close}>
                Cancel
              </Button>
              <Button type="submit" disabled={submitting || !slug || !name}>
                {submitting ? "Creating…" : "Create"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
