"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { Link } from "@/i18n/navigation";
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
import { ToolSpecDisclosure } from "./[slug]/_components/tool-spec-disclosure";
import { ToolListReveal } from "./[slug]/_components/tool-list-reveal";
import { ToolFlowTrigger } from "./[slug]/_components/tool-flow-provider";
import { TOOL_KIND_METADATA } from "@/lib/mcp/tools/tool-metadata";

export type ToolListItem = {
  id: string;
  toolKind: string;
  toolName: string;
  title: string | null;
  description: string;
  config: Record<string, unknown>;
};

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
    <>
      <ToolListReveal
        collapsible={tools.map((t) => {
          const meta = TOOL_KIND_METADATA[t.toolKind];
          const ids = extractCollectionIds(t);
          const attached = ids
            .map((id) => collections.find((c) => c.id === id))
            .filter((c): c is CollectionPickerRow => Boolean(c));
          return (
            <div key={t.id} className="grid gap-0">
              <ToolSpecDisclosure
                tool={{
                  name: t.toolName,
                  kind: t.toolKind,
                  title: t.title || meta?.defaultTitle || t.toolKind,
                  description: t.description || meta?.defaultDescription || null,
                  annotations: meta?.defaultAnnotations ?? null,
                  params: meta?.params ?? [],
                }}
                actions={
                  <>
                    <ToolFlowTrigger name={t.toolName} />
                    <TestToolButton
                      serverSlug={serverSlug}
                      toolName={t.toolName}
                      toolKind={t.toolKind}
                      description={t.description || null}
                    />
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={tr("rowActionsAriaLabel")}
                          >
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
                  </>
                }
              />
              {t.toolKind === "search_knowledge" && attached.length > 0 ? (
                <div className="border-border bg-surface-1 -mt-px grid gap-1 rounded-b-md border border-t-0 px-3 py-2">
                  <div className="text-muted-foreground text-[10px] font-medium tracking-wide uppercase">
                    {tr("searchesLabel")}
                  </div>
                  <ul className="grid gap-1">
                    {attached.map((c) => (
                      <li
                        key={c.id}
                        className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]"
                      >
                        <Link
                          href={`/collections/${c.slug}`}
                          className="font-medium tracking-[-0.005em] underline-offset-2 hover:underline"
                        >
                          {c.name}
                        </Link>
                        <code className="text-muted-foreground font-mono text-[10px]">
                          {c.slug}
                        </code>
                        <span aria-hidden className="text-muted-foreground">
                          ·
                        </span>
                        <span className="text-muted-foreground font-mono text-[10px]">
                          {c.modelName}
                        </span>
                        <span aria-hidden className="text-muted-foreground">
                          ·
                        </span>
                        <span className="text-muted-foreground font-mono text-[10px]">
                          {c.dim}d
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          );
        })}
      />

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
    </>
  );
}

function extractCollectionIds(tool: ToolListItem): string[] {
  const raw = tool.config.collectionIds;
  if (!Array.isArray(raw)) return [];
  return raw.filter((x): x is string => typeof x === "string");
}
