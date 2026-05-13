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
import { Alert, AlertDescription } from "@/components/ui/alert";
import { createMcpServerAction } from "@/app/actions/mcp-servers";

export function NewMcpServerDialog() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [slug, setSlug] = useState("");
  const [name, setName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [bearerOnce, setBearerOnce] = useState<{ token: string; endpoint: string } | null>(null);

  function close() {
    setOpen(false);
    setTimeout(() => {
      setSlug("");
      setName("");
      setBearerOnce(null);
    }, 200);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const created = await createMcpServerAction({ slug, name });
      setBearerOnce({ token: created.mcpBearerToken, endpoint: created.mcpEndpoint });
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create MCP server");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <Button onClick={() => setOpen(true)}>+ New MCP server</Button>
      <Dialog open={open} onOpenChange={(o) => (o ? setOpen(o) : close())}>
        <DialogContent className="sm:max-w-md">
          {!bearerOnce ? (
            <>
              <DialogHeader>
                <DialogTitle>New MCP server</DialogTitle>
                <DialogDescription>
                  The slug becomes part of the MCP URL (<code>/mcp/{`{slug}`}</code>) and can't be
                  changed later. Tools are attached after creation.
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
            </>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle>MCP server created</DialogTitle>
                <DialogDescription>
                  Copy the bearer token now — it's the only time it's shown. Lost it? Delete and
                  recreate the MCP server.
                </DialogDescription>
              </DialogHeader>
              <Alert>
                <AlertDescription className="grid gap-2 text-xs">
                  <div>
                    <div className="text-muted-foreground">MCP endpoint</div>
                    <code className="break-all">{bearerOnce.endpoint}</code>
                  </div>
                  <div>
                    <div className="text-muted-foreground">Bearer token</div>
                    <code className="break-all">{bearerOnce.token}</code>
                  </div>
                </AlertDescription>
              </Alert>
              <DialogFooter>
                <Button onClick={close}>I've saved it</Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
