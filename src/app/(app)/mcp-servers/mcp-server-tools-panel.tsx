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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { addToolAction, deleteToolAction } from "@/app/actions/mcp-servers";

type Tool = {
  id: string;
  toolKind: string;
  toolName: string;
  config: Record<string, unknown>;
};

type CollectionOption = { id: string; slug: string; name: string };

export function McpServerToolsPanel({
  serverId,
  initialTools,
  collections,
}: {
  serverId: string;
  initialTools: Tool[];
  collections: CollectionOption[];
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [toolKind, setToolKind] = useState<"search_knowledge">("search_knowledge");
  const [toolName, setToolName] = useState("search_knowledge");
  const [collectionId, setCollectionId] = useState("");
  const [submitting, setSubmitting] = useState(false);

  function close() {
    setOpen(false);
    setTimeout(() => {
      setToolKind("search_knowledge");
      setToolName("search_knowledge");
      setCollectionId("");
    }, 200);
  }

  async function onAdd(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      await addToolAction(serverId, { toolKind, toolName, config: { collectionId } });
      toast.success("Tool attached");
      router.refresh();
      close();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to attach tool");
    } finally {
      setSubmitting(false);
    }
  }

  async function onRemove(toolId: string) {
    if (!confirm("Remove this tool? The MCP server will stop exposing it.")) return;
    try {
      await deleteToolAction(toolId);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to remove tool");
    }
  }

  return (
    <div className="grid gap-3 text-xs">
      <div className="flex items-center justify-between">
        <span className="text-muted-foreground">Tools ({initialTools.length})</span>
        <Button size="sm" variant="outline" onClick={() => setOpen(true)} disabled={collections.length === 0}>
          + Add tool
        </Button>
      </div>
      {initialTools.length === 0 ? (
        <p className="text-muted-foreground">No tools attached yet.</p>
      ) : (
        <ul className="grid gap-2">
          {initialTools.map((t) => (
            <li
              key={t.id}
              className="bg-muted/30 grid grid-cols-[1fr_auto] items-center gap-2 rounded border p-2"
            >
              <div className="grid gap-1">
                <div className="flex items-center gap-2">
                  <Badge variant="outline">{t.toolKind}</Badge>
                  <code className="font-mono text-xs">{t.toolName}</code>
                </div>
                <div className="text-muted-foreground text-[11px]">
                  {renderToolConfig(t, collections)}
                </div>
              </div>
              <Button size="sm" variant="ghost" onClick={() => onRemove(t.id)}>
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}

      <Dialog open={open} onOpenChange={(o) => (o ? setOpen(o) : close())}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Attach tool</DialogTitle>
            <DialogDescription>
              Choose the tool kind, give it a wire-format name (what eneo's MCP client sees), and
              point it at a Collection.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={onAdd} className="grid gap-4">
            <div className="grid gap-2">
              <Label htmlFor="kind">Tool kind</Label>
              <Select value={toolKind} onValueChange={(v) => v && setToolKind(v as "search_knowledge")}>
                <SelectTrigger id="kind">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="search_knowledge">search_knowledge</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="toolName">Tool name (wire format)</Label>
              <Input
                id="toolName"
                required
                pattern="^[a-z0-9_]+$"
                placeholder="search_knowledge"
                value={toolName}
                onChange={(e) => setToolName(e.target.value)}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="collection">Collection</Label>
              <Select value={collectionId} onValueChange={(v) => v && setCollectionId(v)} required>
                <SelectTrigger id="collection">
                  <SelectValue placeholder="Choose a Collection">
                    {(value) => {
                      const c = collections.find((x) => x.id === value);
                      return c ? `${c.name} · ${c.slug}` : "Choose a Collection";
                    }}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {collections.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name} <span className="text-muted-foreground">· {c.slug}</span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={close}>
                Cancel
              </Button>
              <Button type="submit" disabled={submitting || !toolName || !collectionId}>
                {submitting ? "Attaching…" : "Attach"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/**
 * Human-readable summary of an MCP tool's config. Each tool kind has its
 * own config shape; we render a relevant slice (e.g. the Collection name
 * for `search_knowledge`) instead of dumping raw JSON.
 */
function renderToolConfig(tool: Tool, collections: CollectionOption[]): React.ReactNode {
  if (tool.toolKind === "search_knowledge") {
    const id = typeof tool.config.collectionId === "string" ? tool.config.collectionId : null;
    const c = id ? collections.find((x) => x.id === id) : undefined;
    if (c)
      return (
        <>
          Collection: <span className="font-medium">{c.name}</span>{" "}
          <code className="font-mono">{c.slug}</code>
        </>
      );
    return (
      <>
        Collection: <code className="font-mono">{id ?? "(missing)"}</code> (not found in current
        list)
      </>
    );
  }
  return <code className="font-mono">{JSON.stringify(tool.config)}</code>;
}
