"use client";

import { createContext, useContext, useMemo, useState } from "react";
import { Workflow } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import type { FlowToolSummary } from "@/lib/mcp/tools/flow-tool-summary";
import { ToolFlowDialog } from "./tool-flow-dialog";

type ToolFlowContextValue = {
  tools: FlowToolSummary[];
  open: (toolName: string) => void;
};

const ToolFlowContext = createContext<ToolFlowContextValue | null>(null);

function useToolFlow(): ToolFlowContextValue {
  const ctx = useContext(ToolFlowContext);
  if (!ctx) throw new Error("useToolFlow must be used inside <ToolFlowProvider>");
  return ctx;
}

/**
 * Holds the single shared tool-flow dialog for one tool-surface section and the
 * selected-tool state. Wrap a server-rendered tool surface in this and drop
 * `<ToolFlowTrigger name=… />` into each card's actions — the triggers open the
 * dialog pre-focused on their tool. Renders as a fragment so it doesn't disturb
 * the surrounding grid layout (the dialog itself is portaled).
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
      open: (toolName: string) => {
        setSelected(toolName);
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
 * A subtle icon-only affordance that opens the shared dialog focused on `name`.
 * Kept icon-only (ghost) so it reads as a secondary action alongside the gear /
 * description-edit icons, not as a primary button.
 */
export function ToolFlowTrigger({ name }: { name: string }) {
  const t = useTranslations("McpServers.toolFlow");
  const { open } = useToolFlow();
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      onClick={() => open(name)}
      aria-label={t("viewFlow")}
      title={t("viewFlow")}
    >
      <Workflow />
    </Button>
  );
}
