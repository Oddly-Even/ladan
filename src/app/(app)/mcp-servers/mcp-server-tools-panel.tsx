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
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  addToolAction,
  deleteToolAction,
  updateToolAction,
} from "@/app/actions/mcp-servers";

type Tool = {
  id: string;
  toolKind: string;
  toolName: string;
  description: string;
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
  const [addOpen, setAddOpen] = useState(false);
  const [editingTool, setEditingTool] = useState<Tool | null>(null);

  return (
    <div className="grid gap-3 text-xs">
      <div className="flex items-center justify-between">
        <span className="text-muted-foreground">Tools ({initialTools.length})</span>
        <Button
          size="sm"
          variant="outline"
          onClick={() => setAddOpen(true)}
          disabled={collections.length === 0}
        >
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
              className="bg-muted/30 grid grid-cols-[1fr_auto] items-start gap-2 rounded border p-2"
            >
              <div className="grid gap-1">
                <div className="flex items-center gap-2">
                  <Badge variant="outline">{t.toolKind}</Badge>
                  <code className="font-mono text-xs">{t.toolName}</code>
                </div>
                <div className="text-muted-foreground text-[11px]">
                  {renderToolConfig(t, collections)}
                </div>
                <div className="text-foreground text-xs italic">
                  {t.description ? (
                    <>“{t.description}”</>
                  ) : (
                    <span className="text-muted-foreground not-italic">
                      (no custom description — using kind default)
                    </span>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-1">
                <Button size="sm" variant="ghost" onClick={() => setEditingTool(t)}>
                  Edit
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-destructive"
                  onClick={() => onRemove(t.id, router)}
                >
                  Remove
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <AddToolDialog
        serverId={serverId}
        collections={collections}
        open={addOpen}
        onOpenChange={setAddOpen}
        onAdded={() => router.refresh()}
      />

      {editingTool ? (
        <EditToolDialog
          tool={editingTool}
          collections={collections}
          open={!!editingTool}
          onOpenChange={(o) => !o && setEditingTool(null)}
          onSaved={() => {
            setEditingTool(null);
            router.refresh();
          }}
        />
      ) : null}
    </div>
  );
}

async function onRemove(toolId: string, router: ReturnType<typeof useRouter>) {
  if (!confirm("Remove this tool? The MCP server will stop exposing it.")) return;
  try {
    await deleteToolAction(toolId);
    router.refresh();
  } catch (err) {
    toast.error(err instanceof Error ? err.message : "Failed to remove tool");
  }
}

// ---------------------------------------------------------------------------
// Add-tool dialog
// ---------------------------------------------------------------------------

function AddToolDialog({
  serverId,
  collections,
  open,
  onOpenChange,
  onAdded,
}: {
  serverId: string;
  collections: CollectionOption[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAdded: () => void;
}) {
  const [toolKind, setToolKind] = useState<"search_knowledge">("search_knowledge");
  const [toolName, setToolName] = useState("search_knowledge");
  const [description, setDescription] = useState("");
  const [collectionId, setCollectionId] = useState("");
  const [submitting, setSubmitting] = useState(false);

  function close() {
    onOpenChange(false);
    setTimeout(() => {
      setToolKind("search_knowledge");
      setToolName("search_knowledge");
      setDescription("");
      setCollectionId("");
    }, 200);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      await addToolAction(serverId, {
        toolKind,
        toolName,
        description,
        config: { collectionId },
      });
      toast.success("Tool attached");
      onAdded();
      close();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to attach tool");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => (o ? onOpenChange(o) : close())}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Attach tool</DialogTitle>
          <DialogDescription>
            Choose the tool kind, give it a wire-format name + description (what the LLM uses to
            decide when to call it), and point it at a Collection.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="grid gap-4">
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
            <Label htmlFor="description">Description for the LLM</Label>
            <Textarea
              id="description"
              rows={3}
              placeholder="e.g. Search the publicly indexed sundsvall.se /upplev section for events, opening hours, and visitor information."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
            <p className="text-muted-foreground text-xs">
              Leave empty to use the kind's default description. Be specific about what content
              this tool covers — that's how the LLM decides between multiple <code>search_knowledge</code>
              {" "}instances on the same MCP server.
            </p>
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
  );
}

// ---------------------------------------------------------------------------
// Edit-tool dialog
// ---------------------------------------------------------------------------

function EditToolDialog({
  tool,
  collections,
  open,
  onOpenChange,
  onSaved,
}: {
  tool: Tool;
  collections: CollectionOption[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const [description, setDescription] = useState(tool.description);
  const initialCollectionId =
    typeof tool.config.collectionId === "string" ? tool.config.collectionId : "";
  const [collectionId, setCollectionId] = useState(initialCollectionId);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const patch: { description?: string; config?: Record<string, unknown> } = {};
      if (description !== tool.description) patch.description = description;
      if (collectionId !== initialCollectionId) patch.config = { collectionId };
      if (Object.keys(patch).length === 0) {
        toast.info("Nothing changed");
        onOpenChange(false);
        return;
      }
      await updateToolAction(tool.id, patch);
      toast.success("Tool updated");
      onSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update tool");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            Edit tool <code className="font-mono text-sm">{tool.toolName}</code>
          </DialogTitle>
          <DialogDescription>
            Kind (<code>{tool.toolKind}</code>) and wire-format name are immutable — MCP clients
            cache tool descriptors by name. To rename, remove and re-add.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="grid gap-4">
          <div className="grid gap-2">
            <Label htmlFor="edit-description">Description for the LLM</Label>
            <Textarea
              id="edit-description"
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
            <p className="text-muted-foreground text-xs">
              Empty = use the kind's default description.
            </p>
          </div>
          {tool.toolKind === "search_knowledge" ? (
            <div className="grid gap-2">
              <Label htmlFor="edit-collection">Collection</Label>
              <Select
                value={collectionId}
                onValueChange={(v) => v && setCollectionId(v)}
                required
              >
                <SelectTrigger id="edit-collection">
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
          ) : null}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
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
