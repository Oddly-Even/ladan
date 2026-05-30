"use client";

import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Check, Copy, Plug, ArrowUpRight } from "lucide-react";
import { useTranslations } from "next-intl";

import { Link } from "@/i18n/navigation";

import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { cn } from "@/lib/utils";
import {
  TemplatePickerDialog,
  type CollectionOption,
  type CompletionModelOption,
  type EmbeddingModelOption,
} from "@/app/[locale]/(app)/mcp-servers/_components/template-picker-dialog";
import type { TemplateForUi } from "@/app/actions/mcp-templates";
import type { McpServerExposingCollection } from "@/lib/mcp/mcp-servers";

function seedCollectionParameter(
  templates: TemplateForUi[],
  collectionSlug: string,
): Record<string, unknown> {
  for (const t of templates) {
    for (const [key, decl] of Object.entries(t.parameters)) {
      if (decl.type === "collection_list") {
        return { [key]: [collectionSlug] };
      }
      if (decl.type === "collection_single") {
        return { [key]: collectionSlug };
      }
    }
  }
  return {};
}

/**
 * Side panel shown on the Collection detail page. Lists every MCP server
 * exposing this Collection and offers a template-aware "+ Expose as MCP"
 * action when none exist yet.
 *
 * The expose flow opens the shared `TemplatePickerDialog` with two
 * adaptations: (a) templates are filtered to ones that accept a collection
 * parameter, and (b) the current Collection slug is pre-filled into the
 * first matching `collection_list` / `collection_single` parameter.
 *
 * Read-only otherwise: managing tools happens on `/mcp-servers/{slug}` —
 * the "Manage →" link navigates to the dedicated server page.
 */
export function McpExposurePanel({
  collectionSlug,
  servers,
  templates,
  collections,
  completionModels,
  embeddingModels,
  defaultEmbeddingModelId,
  defaultCompletionModelId,
}: {
  collectionSlug: string;
  servers: McpServerExposingCollection[];
  templates: TemplateForUi[];
  collections: CollectionOption[];
  completionModels: CompletionModelOption[];
  embeddingModels: EmbeddingModelOption[];
  defaultEmbeddingModelId?: string;
  defaultCompletionModelId?: string;
}) {
  const t = useTranslations("Collections.mcpExposure");
  const [exposeOpen, setExposeOpen] = useState(false);

  // Filter to templates that have at least one collection_* parameter.
  const eligibleTemplates = useMemo(
    () =>
      templates.filter((t) =>
        Object.values(t.parameters).some(
          (p) => p.type === "collection_list" || p.type === "collection_single",
        ),
      ),
    [templates],
  );

  // Pre-fill: find the first collection_list / collection_single parameter
  // across the eligible templates and seed it with the current Collection's
  // slug. Other parameters stay blank for the operator to fill.
  const initialParameterValues = useMemo<Record<string, unknown>>(
    () => seedCollectionParameter(eligibleTemplates, collectionSlug),
    [eligibleTemplates, collectionSlug],
  );

  return (
    <aside className="grid gap-3 lg:sticky lg:top-7 lg:self-start">
      <div className="flex items-baseline justify-between">
        <h2 className="text-foreground text-[13px] font-medium tracking-[-0.005em]">
          {t("title")}
        </h2>
        {servers.length > 0 ? (
          <span className="text-muted-foreground text-[11px]">
            {t("serverCount", { count: servers.length })}
          </span>
        ) : null}
      </div>

      {servers.length === 0 ? (
        <Card className="px-4">
          <EmptyState
            size="sm"
            icon={<Plug className="size-4" strokeWidth={1.5} />}
            title={t("emptyTitle")}
            description={t("emptyDescription")}
            primaryAction={
              <Button
                onClick={() => setExposeOpen(true)}
                disabled={eligibleTemplates.length === 0}
                size="sm"
              >
                {t("exposeButton")}
              </Button>
            }
          />
        </Card>
      ) : (
        <div className="grid gap-2">
          {servers.map((s) => (
            <ServerCard key={s.id} server={s} />
          ))}
          <Button
            onClick={() => setExposeOpen(true)}
            disabled={eligibleTemplates.length === 0}
            size="sm"
            variant="outline"
          >
            {t("exposeAnotherButton")}
          </Button>
        </div>
      )}

      <TemplatePickerDialog
        open={exposeOpen}
        onOpenChange={setExposeOpen}
        templates={eligibleTemplates}
        collections={collections}
        completionModels={completionModels}
        embeddingModels={embeddingModels}
        defaultEmbeddingModelId={defaultEmbeddingModelId}
        defaultCompletionModelId={defaultCompletionModelId}
        initialParameterValues={initialParameterValues}
      />
    </aside>
  );
}

function ServerCard({ server }: { server: McpServerExposingCollection }) {
  const t = useTranslations("Collections.mcpExposure");
  const [copied, setCopied] = useState(false);

  async function copyEndpoint() {
    try {
      await navigator.clipboard.writeText(server.mcpEndpoint);
      setCopied(true);
      toast.success(t("toastCopied"));
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error(t("toastCopyFailed"));
    }
  }

  return (
    <Card className="grid gap-3 px-4 py-3">
      <div className="grid gap-1">
        <div className="flex items-center gap-2">
          <span aria-hidden className="bg-brand size-1.5 shrink-0 rounded-full" />
          <span className="truncate text-[13px] font-medium tracking-[-0.005em]">
            {server.name}
          </span>
        </div>
        <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px]">
          <code className="truncate font-mono">{server.slug}</code>
          <Badge variant="outline" className="font-mono">
            {server.authMode === "oauth" ? "oauth" : "api-key"}
          </Badge>
        </div>
      </div>

      <button
        type="button"
        onClick={copyEndpoint}
        title={server.mcpEndpoint}
        className={cn(
          "group border-border-subtle bg-surface-1 hover:bg-surface-2 flex min-w-0 items-center justify-between gap-2 rounded-md border px-2 py-1.5 text-left text-[11px] transition-colors duration-150 ease-[var(--ease-out-quart)]",
        )}
      >
        <code className="text-foreground min-w-0 flex-1 truncate font-mono">
          {server.mcpEndpoint}
        </code>
        {copied ? (
          <Check className="text-success size-3 shrink-0" aria-hidden />
        ) : (
          <Copy
            className="text-muted-foreground group-hover:text-foreground size-3 shrink-0 transition-colors"
            aria-hidden
          />
        )}
      </button>

      <div className="flex flex-wrap items-center gap-1.5">
        {server.tools.map((t) => (
          <Badge key={t.id} variant="soft" className="font-mono">
            {t.toolName}
          </Badge>
        ))}
      </div>

      <Link
        href={`/mcp-servers/${server.slug}`}
        className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-[11px] transition-colors"
      >
        {t("manageLink")}
        <ArrowUpRight className="size-3" aria-hidden />
      </Link>
    </Card>
  );
}
