"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown, Layers, Sparkles } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  TemplatePickerDialog,
  type CollectionOption,
  type CompletionModelOption,
  type EmbeddingModelOption,
} from "./_components/template-picker-dialog";
import { UnifiedServerDialog, type MemberCandidate } from "./_components/unified-server-dialog";
import type { TemplateForUi } from "@/app/actions/mcp-templates";

/**
 * "+ New MCP server" entry-point. A dropdown offers two flows:
 *   - From a template → the shared `TemplatePickerDialog` wizard.
 *   - Unified server → compose existing servers' tools behind one endpoint.
 */
export function NewMcpServerDialog({
  templates,
  collections,
  completionModels,
  embeddingModels,
  defaultEmbeddingModelId,
  defaultCompletionModelId,
  defaultTranscriptionModelId,
  memberCandidates,
}: {
  templates: TemplateForUi[];
  collections: CollectionOption[];
  completionModels: CompletionModelOption[];
  embeddingModels: EmbeddingModelOption[];
  defaultEmbeddingModelId?: string;
  defaultCompletionModelId?: string;
  defaultTranscriptionModelId?: string;
  memberCandidates: MemberCandidate[];
}) {
  const t = useTranslations("McpServers.newDialog");
  const [templateOpen, setTemplateOpen] = useState(false);
  const [unifiedOpen, setUnifiedOpen] = useState(false);

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button disabled={templates.length === 0}>
              {t("openButton")}
              <ChevronDown className="size-4" />
            </Button>
          }
        />
        <DropdownMenuContent align="end" className="w-80">
          <DropdownMenuItem
            onClick={() => setTemplateOpen(true)}
            className="items-start gap-2.5 py-2 whitespace-normal"
          >
            <Sparkles className="mt-0.5 size-4" />
            <div className="grid gap-0.5">
              <span className="text-sm font-medium">{t("fromTemplate")}</span>
              <span className="text-muted-foreground text-[11px] leading-snug">
                {t("fromTemplateHelp")}
              </span>
            </div>
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => setUnifiedOpen(true)}
            disabled={memberCandidates.length === 0}
            className="items-start gap-2.5 py-2 whitespace-normal"
          >
            <Layers className="mt-0.5 size-4" />
            <div className="grid gap-0.5">
              <span className="text-sm font-medium">{t("unified")}</span>
              <span className="text-muted-foreground text-[11px] leading-snug">
                {t("unifiedHelp")}
              </span>
            </div>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <p className="text-muted-foreground px-2 py-1.5 text-[11px] leading-snug">
            {t("gateNote")}
          </p>
        </DropdownMenuContent>
      </DropdownMenu>

      <TemplatePickerDialog
        open={templateOpen}
        onOpenChange={setTemplateOpen}
        templates={templates}
        collections={collections}
        completionModels={completionModels}
        embeddingModels={embeddingModels}
        defaultEmbeddingModelId={defaultEmbeddingModelId}
        defaultCompletionModelId={defaultCompletionModelId}
        defaultTranscriptionModelId={defaultTranscriptionModelId}
      />
      <UnifiedServerDialog
        open={unifiedOpen}
        onOpenChange={setUnifiedOpen}
        candidates={memberCandidates}
        mode="create"
      />
    </>
  );
}
