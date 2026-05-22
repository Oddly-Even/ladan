"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { deleteToolAction } from "@/app/actions/mcp-servers";
import {
  SearchToolDialog,
  type CollectionPickerRow,
} from "./[slug]/_components/search-tool-dialog";
import { TestToolButton } from "@/app/[locale]/(app)/_components/test-tool-button";

export type ToolListItem = {
  id: string;
  toolKind: string;
  toolName: string;
  description: string;
  config: Record<string, unknown>;
};

/**
 * Renders the list of tools attached to an MCP server. Each row shows the
 * kind + wire name + the Collections it searches (when kind is
 * `search_knowledge`) and exposes a 3-dot menu for Edit / Remove.
 *
 * The page-level "+ Add tool" affordance lives on the slug page so this
 * panel renders only the list and its per-row actions — keeps the section
 * header from duplicating.
 */
export function McpServerToolsPanel({
  serverSlug,
  tools,
  collections,
}: {
  serverSlug: string;
  tools: ToolListItem[];
  collections: CollectionPickerRow[];
}) {
  const tr = useTranslations("McpServers.toolsPanel");
  const tCommon = useTranslations("Common");
  const router = useRouter();
  const [editing, setEditing] = useState<ToolListItem | null>(null);

  async function onRemove(toolId: string) {
    if (!confirm(tr("confirmRemove"))) return;
    try {
      await deleteToolAction(toolId);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tr("toastRemoveFailed"));
    }
  }

  if (tools.length === 0) {
    return (
      <div className="border-border-subtle text-muted-foreground rounded-lg border border-dashed px-4 py-8 text-center text-[12px]">
        {tr("empty")}
      </div>
    );
  }

  return (
    <div className="grid gap-2">
      {tools.map((t) => {
        const ids = extractCollectionIds(t);
        const attached = ids
          .map((id) => collections.find((c) => c.id === id))
          .filter((c): c is CollectionPickerRow => Boolean(c));
        return (
          <div
            key={t.id}
            className="border-border-subtle bg-card ring-foreground/5 grid gap-2 rounded-lg border px-4 py-3 ring-1"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="grid min-w-0 gap-1">
                <div className="flex items-center gap-2">
                  <Badge variant="outline" className="font-mono text-[10px]">
                    {t.toolKind}
                  </Badge>
                  <code className="truncate font-mono text-[12px]">{t.toolName}</code>
                </div>
                {t.description ? (
                  <p className="text-muted-foreground text-[12px] italic">
                    &ldquo;{t.description}&rdquo;
                  </p>
                ) : (
                  <p className="text-muted-foreground text-[11px]">{tr("noCustomDescription")}</p>
                )}
              </div>
              <div className="flex items-center gap-1">
                <TestToolButton
                  serverSlug={serverSlug}
                  toolName={t.toolName}
                  toolKind={t.toolKind}
                  description={t.description || null}
                />
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button size="icon-sm" variant="ghost" aria-label={tr("rowActionsAriaLabel")}>
                        <MoreHorizontal />
                      </Button>
                    }
                  />
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onClick={() => setEditing(t)}>
                      <Pencil />
                      {tCommon("edit")}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="destructive" onClick={() => onRemove(t.id)}>
                      <Trash2 />
                      {tr("remove")}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
            {t.toolKind === "search_knowledge" ? (
              <div className="border-border-subtle grid gap-1 border-t pt-2">
                <div className="text-muted-foreground text-[11px] tracking-wide uppercase">
                  {tr("searchesLabel")}
                </div>
                {attached.length === 0 ? (
                  <div className="text-muted-foreground text-[12px]">
                    {tr("noCollectionsInScope")}
                  </div>
                ) : (
                  <ul className="grid gap-1">
                    {attached.map((c) => (
                      <li
                        key={c.id}
                        className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px]"
                      >
                        <span className="font-medium tracking-[-0.005em]">{c.name}</span>
                        <code className="text-muted-foreground font-mono text-[11px]">
                          {c.slug}
                        </code>
                        <span aria-hidden className="text-muted-foreground">
                          ·
                        </span>
                        <span className="text-muted-foreground font-mono text-[11px]">
                          {c.modelName}
                        </span>
                        <span aria-hidden className="text-muted-foreground">
                          ·
                        </span>
                        <span className="text-muted-foreground font-mono text-[11px]">
                          {c.dim}d
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : null}
          </div>
        );
      })}

      {editing ? (
        <SearchToolDialog
          open={!!editing}
          onOpenChange={(o) => !o && setEditing(null)}
          mode={{
            kind: "edit",
            toolId: editing.id,
            currentToolName: editing.toolName,
            currentCollectionIds: extractCollectionIds(editing),
            currentDescription: editing.description,
          }}
          serverSlug={serverSlug}
          collections={collections}
        />
      ) : null}
    </div>
  );
}

function extractCollectionIds(tool: ToolListItem): string[] {
  const raw = tool.config.collectionIds;
  if (!Array.isArray(raw)) return [];
  return raw.filter((x): x is string => typeof x === "string");
}
