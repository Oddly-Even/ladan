"use client";

/**
 * Shared chat-message rendering for the operator chat surfaces — the MCP-server
 * playground (`playground-chat-panel.tsx`) and the completion-endpoint preview
 * (`completion-endpoints`). Renders text (markdown), grouped tool calls with
 * collapsible input/output, and the optional plan/elicitation parts.
 *
 * Elicitation is opt-in via props: surfaces that wire a server→client
 * elicitation handler (the playground) pass `onAnswerElicitation`; surfaces that
 * don't (read-only endpoint preview) omit it and never emit those parts.
 */
import type * as React from "react";
import { useTranslations } from "next-intl";
import type { UIMessage } from "ai";
import { Check, ChevronRight, ListChecks, Loader2, Wrench, X } from "lucide-react";

import { Markdown } from "@/components/ui/markdown";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import type { ElicitationUIData } from "@/lib/mcp/chat/elicitation-ui";
import type { PlanUIData } from "@/lib/mcp/chat/plan-ui";
import {
  PlaygroundElicitationForm,
  type ElicitationAnswer,
} from "../mcp-servers/[slug]/_components/playground-elicitation-form";

export type ChatToolPart = Extract<UIMessage["parts"][number], { type: "dynamic-tool" }>;

export function ChatMessage({
  message,
  answeredElicitations,
  onAnswerElicitation,
}: {
  message: UIMessage;
  answeredElicitations?: Record<string, string>;
  onAnswerElicitation?: (data: ElicitationUIData, answer: ElicitationAnswer) => void;
}) {
  const t = useTranslations("McpServers.chat");
  const isUser = message.role === "user";
  // Surface when the assistant answered from its own knowledge without calling
  // a tool — important test feedback (tool descriptions/prompt didn't compel it,
  // or the model/provider can't tool-call).
  const usedTool = message.parts.some((p) => p.type === "dynamic-tool");
  const hasText = message.parts.some((p) => p.type === "text" && p.text.trim().length > 0);
  return (
    <div className={isUser ? "flex justify-end" : "flex justify-start"}>
      <div
        className={
          isUser
            ? "bg-primary text-primary-foreground max-w-[85%] rounded-lg px-3 py-2 text-[13px] leading-snug"
            : "grid w-full max-w-[90%] min-w-0 gap-2"
        }
      >
        {(() => {
          const blocks: React.ReactNode[] = [];
          const parts = message.parts;
          // Between tool calls the AI SDK emits separators — `step-start` parts
          // and empty text parts. Treat both as non-rendering separators so a run
          // of tool calls stays one connected group.
          const isSeparator = (p: (typeof parts)[number] | undefined) =>
            p?.type === "step-start" || (p?.type === "text" && p.text.trim() === "");
          for (let i = 0; i < parts.length; ) {
            const part = parts[i];
            if (!part || isSeparator(part)) {
              i++;
              continue;
            }
            if (part.type === "text") {
              blocks.push(
                isUser ? (
                  <span key={i} className="whitespace-pre-wrap">
                    {part.text}
                  </span>
                ) : (
                  <Markdown key={i} className="text-[13px] leading-snug [&>*:first-child]:mt-0">
                    {part.text}
                  </Markdown>
                ),
              );
              i++;
            } else if (part.type === "dynamic-tool") {
              const start = i;
              const group: ChatToolPart[] = [];
              while (
                i < parts.length &&
                (parts[i]?.type === "dynamic-tool" || isSeparator(parts[i]))
              ) {
                const p = parts[i];
                if (p?.type === "dynamic-tool") group.push(p as ChatToolPart);
                i++;
              }
              blocks.push(
                <div key={`tools-${start}`} className="grid">
                  {group.map((p, j) => (
                    <div key={p.toolCallId || j}>
                      {j > 0 ? (
                        <span aria-hidden className="bg-border ml-[17px] block h-2 w-px" />
                      ) : null}
                      <ToolCallStep part={p} />
                    </div>
                  ))}
                </div>,
              );
            } else if (part.type === "data-elicitation") {
              const data = (part as { data?: unknown }).data as ElicitationUIData;
              if (onAnswerElicitation) {
                blocks.push(
                  <PlaygroundElicitationForm
                    key={data.elicitationId ?? i}
                    data={data}
                    answered={answeredElicitations?.[data.elicitationId]}
                    onAnswer={onAnswerElicitation}
                  />,
                );
              }
              i++;
            } else if (part.type === "data-plan") {
              blocks.push(<PlanBlock key={`plan-${i}`} data={(part as { data: PlanUIData }).data} />);
              i++;
            } else {
              i++;
            }
          }
          return blocks;
        })()}
        {!isUser && hasText && !usedTool ? (
          <p className="text-muted-foreground flex items-center gap-1 text-[11px] italic">
            <Wrench className="size-3 shrink-0" />
            {t("noToolsUsed")}
          </p>
        ) : null}
      </div>
    </div>
  );
}

function PlanBlock({ data }: { data: PlanUIData }) {
  const t = useTranslations("McpServers.chat");
  const planning = data.status === "planning";
  const hasBody = data.steps.length > 0 || data.plan.trim().length > 0;
  return (
    <Collapsible defaultOpen className="bg-muted/40 w-full min-w-0 rounded-md border text-[12px]">
      <CollapsibleTrigger className="group flex w-full items-center gap-2 px-2.5 py-1.5 text-left">
        {planning ? (
          <Loader2 className="text-muted-foreground size-3.5 shrink-0 animate-spin" />
        ) : (
          <ListChecks className="text-muted-foreground size-3.5 shrink-0" />
        )}
        <span className="font-medium">{planning ? t("planning") : t("plan")}</span>
        {hasBody ? (
          <ChevronRight className="ml-auto size-3.5 shrink-0 transition-transform group-data-[state=open]:rotate-90" />
        ) : null}
      </CollapsibleTrigger>
      {hasBody ? (
        <CollapsibleContent className="grid gap-1.5 px-2.5 pb-2.5">
          {data.steps.length > 0 ? (
            <ul className="grid gap-0.5">
              {data.steps.map((s) => (
                <li key={s.id} className="text-muted-foreground flex items-center gap-1.5">
                  {s.state === "running" ? (
                    <Loader2 className="size-3 shrink-0 animate-spin" />
                  ) : s.state === "error" ? (
                    <X className="text-destructive size-3 shrink-0" />
                  ) : (
                    <Check className="text-success size-3 shrink-0" />
                  )}
                  <code className="text-[11px]">{s.tool}</code>
                </li>
              ))}
            </ul>
          ) : null}
          {data.plan.trim() ? (
            <Markdown className="text-[12px] leading-snug [&>*:first-child]:mt-0">
              {data.plan}
            </Markdown>
          ) : null}
        </CollapsibleContent>
      ) : null}
    </Collapsible>
  );
}

function ToolCallStep({ part }: { part: ChatToolPart }) {
  const t = useTranslations("McpServers.chat");
  const running = part.state === "input-streaming" || part.state === "input-available";
  const tone =
    part.state === "output-error"
      ? { card: "border-destructive/30 bg-destructive/10", icon: "text-destructive" }
      : part.state === "output-available"
        ? { card: "border-success/30 bg-success-muted/40", icon: "text-success" }
        : { card: "border-warning/30 bg-warning-muted/40", icon: "text-warning" };

  return (
    <Collapsible className={cn("w-full min-w-0 rounded-md border text-[12px]", tone.card)}>
      <CollapsibleTrigger className="group flex w-full items-center gap-2 px-2.5 py-1.5 text-left">
        {running ? (
          <Loader2 className={cn("size-3.5 shrink-0 animate-spin", tone.icon)} />
        ) : (
          <Wrench className={cn("size-3.5 shrink-0", tone.icon)} />
        )}
        <span className="min-w-0 truncate font-medium">{part.title ?? part.toolName}</span>
        <span className="text-muted-foreground ml-auto shrink-0">
          {running ? t("toolRunning") : t("toolDone")}
        </span>
        <ChevronRight className="text-muted-foreground size-3 shrink-0 transition-transform group-aria-expanded:rotate-90" />
      </CollapsibleTrigger>
      <CollapsibleContent className="grid gap-2 px-2.5 pb-2.5">
        <div className="grid gap-1">
          <span className="text-muted-foreground text-[11px]">{t("toolInput")}</span>
          <pre className="bg-background/60 rounded p-2 font-mono text-[11px] break-all whitespace-pre-wrap">
            {JSON.stringify(part.input ?? {}, null, 2)}
          </pre>
        </div>
        {part.state === "output-available" ? <ToolOutput output={part.output} /> : null}
        {part.state === "output-error" ? (
          <p className="text-destructive text-[11px]">{part.errorText}</p>
        ) : null}
      </CollapsibleContent>
    </Collapsible>
  );
}

/** A resource handle surfaced by a tool result (`resource_link` / embedded `resource`). */
type ToolResourceRef = { uri: string; name?: string; mimeType?: string };

function ToolOutput({ output }: { output: unknown }) {
  const t = useTranslations("McpServers.chat");
  const structured =
    output && typeof output === "object" && "text" in output
      ? (output as { text?: string; resources?: ToolResourceRef[] })
      : null;
  const text = structured ? (structured.text ?? "") : typeof output === "string" ? output : "";
  const fallback = structured ? null : typeof output === "string" ? null : output;
  const resources = structured?.resources ?? [];
  return (
    <div className="grid gap-2">
      <div className="grid gap-1">
        <span className="text-muted-foreground text-[11px]">{t("toolOutput")}</span>
        <pre className="bg-background/60 max-h-60 overflow-auto rounded p-2 font-mono text-[11px] break-all whitespace-pre-wrap">
          {fallback !== null ? JSON.stringify(fallback, null, 2) : text || "—"}
        </pre>
      </div>
      {resources.length > 0 ? (
        <div className="grid gap-1">
          <span className="text-muted-foreground text-[11px]">{t("toolLinks")}</span>
          <ul className="grid gap-1">
            {resources.map((r, idx) => (
              <li
                key={`${r.uri}-${idx}`}
                className="bg-background/60 rounded p-2 font-mono text-[11px] break-all"
              >
                <span className="font-medium">{r.name ?? r.uri}</span>
                {r.name ? <span className="text-muted-foreground"> — {r.uri}</span> : null}
                {r.mimeType ? <span className="text-muted-foreground"> · {r.mimeType}</span> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
