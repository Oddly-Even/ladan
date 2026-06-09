"use client";

import { createContext, useContext, useMemo, useState } from "react";
import { Waypoints } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { FlowToolSummary } from "@/lib/mcp/tools/flow-tool-summary";
import { ToolFlowDialog } from "./tool-flow-dialog";

type ToolFlowContextValue = {
  tools: FlowToolSummary[];
  /** Open the dialog; pass a tool name to focus it, omit to land on the first. */
  open: (toolName?: string | null) => void;
};

const ToolFlowContext = createContext<ToolFlowContextValue | null>(null);

function useToolFlow(): ToolFlowContextValue {
  const ctx = useContext(ToolFlowContext);
  if (!ctx) throw new Error("useToolFlow must be used inside <ToolFlowProvider>");
  return ctx;
}

/**
 * Holds the single shared tool-flow dialog for one tool-surface section and the
 * selected-tool state. Wrap a tool surface in this and drop a trigger
 * (`<ToolFlowHeaderTrigger />`) into its header — the trigger opens the dialog,
 * which then navigates every tool via its own sidebar. Renders its children plus
 * the dialog (portaled) so it doesn't disturb the surrounding layout.
 */
export function ToolFlowProvider({
  tools,
  children,
}: {
  tools: FlowToolSummary[];
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);

  const value = useMemo<ToolFlowContextValue>(
    () => ({
      tools,
      open: (toolName?: string | null) => {
        if (toolName) setSelected(toolName);
        setOpen(true);
      },
    }),
    [tools],
  );

  return (
    <ToolFlowContext.Provider value={value}>
      {children}
      <ToolFlowDialog
        tools={tools}
        selected={selected}
        onSelect={setSelected}
        open={open}
        onOpenChange={setOpen}
      />
    </ToolFlowContext.Provider>
  );
}

/**
 * Section-level affordance: an icon button (with tooltip) that opens the shared
 * dialog on the whole tool surface. Sits next to the section heading rather than
 * on each row, so the "how do these tools work" entry point reads as one quiet
 * action instead of repeating per tool.
 */
export function ToolFlowHeaderTrigger() {
  const t = useTranslations("McpServers.toolFlow");
  const { open } = useToolFlow();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          // Circled + brand-tinted so it reads as an interactive affordance, not
          // decoration — and echoes the brand request/response nodes in the dialog.
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={() => open()}
            aria-label={t("learnMore")}
            className="border-brand/25 bg-brand-muted/50 text-brand hover:border-brand/50 hover:bg-brand-muted hover:text-brand rounded-full border transition-colors"
          >
            <Waypoints />
          </Button>
        }
      />
      <TooltipContent>{t("learnMore")}</TooltipContent>
    </Tooltip>
  );
}
