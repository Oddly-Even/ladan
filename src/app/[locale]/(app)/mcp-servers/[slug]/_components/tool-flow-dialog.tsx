"use client";

import { Cog, GitBranch, CircleCheck, LogIn, RefreshCw } from "lucide-react";
import { useTranslations } from "next-intl";

import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { FlowToolSummary } from "@/lib/mcp/tools/flow-tool-summary";
import {
  flowSpecForKind,
  type FlowNodeType,
  type FlowStepSpec,
} from "@/lib/mcp/tools/tool-flow-spec";

const NODE_STYLE: Record<FlowNodeType, { Icon: typeof Cog; ring: string }> = {
  request: { Icon: LogIn, ring: "border-brand/30 bg-brand-muted text-brand" },
  process: { Icon: Cog, ring: "border-border bg-surface-2 text-muted-foreground" },
  decision: { Icon: GitBranch, ring: "border-warning/40 bg-warning-muted text-warning" },
  loop: { Icon: RefreshCw, ring: "border-warning/40 bg-warning-muted text-warning" },
  response: { Icon: CircleCheck, ring: "border-brand/30 bg-brand-muted text-brand" },
};

export function ToolFlowDialog({
  tools,
  selected,
  onSelect,
  open,
  onOpenChange,
}: {
  tools: FlowToolSummary[];
  selected: string | null;
  onSelect: (name: string) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("McpServers.toolFlow");
  const selectedTool = tools.find((tool) => tool.name === selected) ?? tools[0] ?? null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="grid max-h-[85vh] grid-rows-[auto_minmax(0,1fr)] overflow-hidden sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t("dialogTitle")}</DialogTitle>
          <DialogDescription>{t("dialogDescription")}</DialogDescription>
        </DialogHeader>

        {tools.length === 0 || !selectedTool ? (
          <p className="text-muted-foreground py-6 text-center text-[12px] italic">{t("empty")}</p>
        ) : (
          <div className="grid min-h-0 gap-4 overflow-hidden sm:grid-cols-[180px_minmax(0,1fr)]">
            <ToolFlowSidebar tools={tools} selected={selectedTool.name} onSelect={onSelect} />
            <div className="min-h-0 overflow-y-auto">
              <ToolFlowTimeline tool={selectedTool} />
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ToolFlowSidebar({
  tools,
  selected,
  onSelect,
}: {
  tools: FlowToolSummary[];
  selected: string;
  onSelect: (name: string) => void;
}) {
  const t = useTranslations("McpServers.toolFlow");
  return (
    <div className="grid min-h-0 content-start gap-1 overflow-y-auto sm:border-r sm:pr-3">
      <span className="text-muted-foreground bg-popover sticky top-0 z-10 px-1 pt-0.5 pb-1 text-[10px] font-medium tracking-wide uppercase">
        {t("sidebarHeader")}
      </span>
      {tools.map((tool) => {
        const active = tool.name === selected;
        return (
          <button
            key={tool.name}
            type="button"
            onClick={() => onSelect(tool.name)}
            aria-pressed={active}
            className={cn(
              "grid gap-0.5 rounded-md border border-transparent px-2 py-1.5 text-left transition-colors",
              active
                ? "border-brand/30 bg-brand-muted/50"
                : "hover:bg-surface-2 text-muted-foreground hover:text-foreground",
            )}
          >
            <span className="truncate text-[12px] font-medium tracking-[-0.01em]">
              {tool.title}
            </span>
            <code className="truncate font-mono text-[10px] opacity-80">{tool.name}</code>
          </button>
        );
      })}
    </div>
  );
}

function ToolFlowTimeline({ tool }: { tool: FlowToolSummary }) {
  const spec = flowSpecForKind(tool.kind);
  return (
    <ol className="grid">
      {spec.steps.map((step, i) => (
        <ToolFlowNode key={step.id} step={step} tool={tool} isLast={i === spec.steps.length - 1} />
      ))}
    </ol>
  );
}

function ToolFlowNode({
  step,
  tool,
  isLast,
}: {
  step: FlowStepSpec;
  tool: FlowToolSummary;
  isLast: boolean;
}) {
  const t = useTranslations("McpServers.toolFlow");
  const { Icon, ring } = NODE_STYLE[step.type];
  // The brand icon already marks the request/response endpoints; a category badge
  // there would just echo the title. Show it only for the internal steps.
  const showTypeBadge = step.type !== "request" && step.type !== "response";
  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)] gap-3">
      <div className="flex flex-col items-center">
        <span
          aria-hidden
          className={cn("flex size-7 items-center justify-center rounded-full border", ring)}
        >
          <Icon className="size-3.5" />
        </span>
        {!isLast ? <span aria-hidden className="bg-border mt-1 w-px flex-1" /> : null}
      </div>
      <div className={cn("min-w-0", isLast ? "pb-1" : "pb-4")}>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[13px] font-medium tracking-[-0.01em]">
            {t(`stepTitle.${step.id}`)}
          </span>
          {showTypeBadge ? (
            <Badge variant="outline" className="text-[10px]">
              {t(`nodeType.${step.type}`)}
            </Badge>
          ) : null}
        </div>
        <p className="text-muted-foreground mt-0.5 text-[12px] leading-snug">
          {t(`stepDesc.${step.descKey}`)}
        </p>

        {step.type === "request" && tool.params.length > 0 ? (
          <div className="mt-1.5 flex flex-wrap gap-1">
            {tool.params.map((p) => (
              <code
                key={p.name}
                className={cn(
                  "bg-surface-2 text-muted-foreground rounded px-1.5 py-0.5 font-mono text-[10px]",
                  p.required && "text-foreground",
                )}
                title={p.description}
              >
                {p.name}
              </code>
            ))}
          </div>
        ) : null}

        {step.loopBackTo && step.loopKey ? (
          <div className="border-warning/30 bg-warning-muted/40 text-warning mt-1.5 flex items-start gap-1.5 rounded-md border px-2 py-1 text-[11px] leading-snug">
            <RefreshCw aria-hidden className="mt-0.5 size-3 shrink-0" />
            <span>
              <span className="font-medium">{t("loopLabel")}</span>
              {` — ${t(`loop.${step.loopKey}`)}`}
            </span>
          </div>
        ) : null}
      </div>
    </li>
  );
}
