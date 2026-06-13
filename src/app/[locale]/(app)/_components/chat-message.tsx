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
import { Check, CircleDashed, ListChecks, Loader2, Wrench, X } from "lucide-react";

import { Markdown } from "@/components/ui/markdown";
import {
  Tool,
  ToolContent,
  ToolHeader,
  ToolInput,
  type ToolState,
} from "@/components/ai-elements/tool";
import { CodeBlock } from "@/components/ai-elements/code-block";
import { Source, Sources, SourcesContent, SourcesTrigger } from "@/components/ai-elements/sources";
import { Task, TaskContent, TaskItem, TaskTrigger } from "@/components/ai-elements/task";
import type { ElicitationUIData } from "@/lib/mcp/chat/elicitation-ui";
import { lastToolCitations, linkifyCitationMarkers } from "@/lib/mcp/chat/citation-links";
import type { PlanUIData } from "@/lib/mcp/chat/plan-ui";
import { PlaygroundElicitationForm, type ElicitationAnswer } from "./playground-elicitation-form";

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
  // or the model/provider can't tool-call). Plan-pass tool calls live inside
  // the data-plan part's steps, not as dynamic-tool parts — they count too.
  const usedTool = message.parts.some(
    (p) =>
      p.type === "dynamic-tool" ||
      (p.type === "data-plan" && (p as { data: PlanUIData }).data.steps.length > 0),
  );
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
          // Make the model's inline [n] markers clickable against the last
          // citing tool call (each tool numbers its citations from 1).
          const proseCitations = isUser ? [] : lastToolCitations(parts);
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
                    {linkifyCitationMarkers(part.text, proseCitations)}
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
              // Collapse consecutive runs of the SAME tool into one summary card
              // ("Sök verktyg ×3"), so a model that searches or retries several
              // times doesn't stack identical cards down the thread. A run of one
              // renders as the plain card it always was.
              const runs = groupConsecutiveByTool(group);
              blocks.push(
                <div key={`tools-${start}`} className="grid">
                  {runs.map((run, j) => (
                    <div key={run[0]?.toolCallId || j}>
                      {j > 0 ? (
                        <span aria-hidden className="bg-border ml-[17px] block h-2 w-px" />
                      ) : null}
                      {run.length === 1 ? (
                        <ToolCallStep part={run[0]!} />
                      ) : (
                        <ToolCallRun parts={run} />
                      )}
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
              blocks.push(
                <PlanBlock key={`plan-${i}`} data={(part as { data: PlanUIData }).data} />,
              );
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
    <Task>
      <TaskTrigger
        icon={
          planning ? (
            <Loader2 className="text-muted-foreground size-3.5 shrink-0 animate-spin" />
          ) : (
            <ListChecks className="text-muted-foreground size-3.5 shrink-0" />
          )
        }
        title={planning ? t("planning") : t("plan")}
        expandable={hasBody}
      />
      {hasBody ? (
        <TaskContent>
          {data.steps.map((s) => (
            <TaskItem key={s.id}>
              {s.state === "running" ? (
                <Loader2 aria-hidden className="size-3 shrink-0 animate-spin" />
              ) : s.state === "error" ? (
                <X aria-hidden className="text-destructive size-3 shrink-0" />
              ) : s.state === "deferred" ? (
                <CircleDashed aria-hidden className="text-muted-foreground size-3 shrink-0" />
              ) : (
                <Check aria-hidden className="text-success size-3 shrink-0" />
              )}
              <code className="text-[11px]">{s.tool}</code>
              {/* State is otherwise icon/color-only — name it for screen readers. */}
              <span className="sr-only">
                {s.state === "running"
                  ? t("planStepRunning")
                  : s.state === "error"
                    ? t("planStepError")
                    : s.state === "deferred"
                      ? t("planStepDeferred")
                      : t("planStepDone")}
              </span>
            </TaskItem>
          ))}
          {data.plan.trim() ? (
            <Markdown className="text-[12px] leading-snug [&>*:first-child]:mt-0">
              {data.plan}
            </Markdown>
          ) : null}
        </TaskContent>
      ) : null}
    </Task>
  );
}

function toolStatusLabel(t: ReturnType<typeof useTranslations>, state: ToolState): string {
  switch (state) {
    case "input-streaming":
      return t("toolPending");
    case "output-available":
      return t("toolDone");
    case "output-error":
      return t("toolError");
    default:
      // input-available + the approval-* states a host may surface mid-call.
      return t("toolRunning");
  }
}

/** Partition a run of tool parts into maximal runs of the same tool name. */
function groupConsecutiveByTool(parts: ChatToolPart[]): ChatToolPart[][] {
  const runs: ChatToolPart[][] = [];
  for (const part of parts) {
    const last = runs[runs.length - 1];
    if (last && last[0]?.toolName === part.toolName) last.push(part);
    else runs.push([part]);
  }
  return runs;
}

/**
 * Aggregate status for a collapsed run: an error anywhere wins, then any
 * still-in-flight call, else all done. Lets the summary pill mirror the run.
 */
function aggregateToolState(parts: ChatToolPart[]): ToolState {
  if (parts.some((p) => p.state === "output-error")) return "output-error";
  const inFlight = parts.find((p) => p.state !== "output-available");
  return inFlight ? inFlight.state : "output-available";
}

function ToolCallStep({ part }: { part: ChatToolPart }) {
  const t = useTranslations("McpServers.chat");
  return (
    <Tool>
      <ToolHeader
        title={part.title ?? part.toolName}
        state={part.state}
        statusLabel={toolStatusLabel(t, part.state)}
      />
      <ToolContent>
        <ToolInput label={t("toolInput")} input={part.input} />
        {part.state === "output-available" ? <ToolOutput output={part.output} /> : null}
        {part.state === "output-error" ? (
          <p className="text-destructive text-[11px]">{part.errorText}</p>
        ) : null}
      </ToolContent>
    </Tool>
  );
}

/**
 * A collapsed run of N calls to the same tool. The outer card shows the title
 * with a "×N" multiplier and the aggregate status; expanding it reveals each
 * individual call (still independently expandable for its own input/output).
 */
function ToolCallRun({ parts }: { parts: ChatToolPart[] }) {
  const t = useTranslations("McpServers.chat");
  const state = aggregateToolState(parts);
  return (
    <Tool>
      <ToolHeader
        title={parts[0]?.title ?? parts[0]?.toolName ?? ""}
        count={parts.length}
        countLabel={t("toolRepeated", { count: parts.length })}
        state={state}
        statusLabel={toolStatusLabel(t, state)}
      />
      <ToolContent>
        <div className="grid">
          {parts.map((p, j) => (
            <div key={p.toolCallId || j}>
              {j > 0 ? <span aria-hidden className="bg-border ml-[17px] block h-2 w-px" /> : null}
              <ToolCallStep part={p} />
            </div>
          ))}
        </div>
      </ToolContent>
    </Tool>
  );
}

/** A resource handle surfaced by a tool result (`resource_link` / embedded `resource`). */
type ToolResourceRef = { uri: string; name?: string; mimeType?: string };
/** A cited source projected from the tool result's `structuredContent.citations`. */
type ToolCitationRef = { n: number; title: string | null; source_url: string };

function ToolOutput({ output }: { output: unknown }) {
  const t = useTranslations("McpServers.chat");
  // Tool results from the MCP adapter are `AdapterToolOutput` ({ text, resources,
  // citations }); fall back gracefully for a plain string / object.
  const structured =
    output && typeof output === "object" && ("text" in output || "citations" in output)
      ? (output as {
          text?: string;
          resources?: ToolResourceRef[];
          citations?: ToolCitationRef[];
        })
      : null;
  const text = structured ? (structured.text ?? "") : typeof output === "string" ? output : "";
  const fallback = structured ? null : typeof output === "string" ? null : output;
  const citations = structured?.citations ?? [];
  const resources = structured?.resources ?? [];
  // When the tool emitted structured citations, the Sources list supersedes the
  // raw embedded-resource URI chips — keep only the image links (visual) in the
  // resource list. Without citations, show every resource (cross-tool handles).
  const linkResources = citations.length
    ? resources.filter((r) => r.mimeType?.startsWith("image/"))
    : resources;

  return (
    <div className="grid gap-2">
      {fallback !== null ? (
        <div className="grid gap-1">
          <span className="text-muted-foreground text-[11px]">{t("toolOutput")}</span>
          <CodeBlock code={JSON.stringify(fallback, null, 2)} language="json" />
        </div>
      ) : text.trim() ? (
        <div className="grid gap-1">
          <span className="text-muted-foreground text-[11px]">{t("toolOutput")}</span>
          <Markdown className="text-[12px] leading-snug [&>*:first-child]:mt-0">
            {linkifyCitationMarkers(text, citations)}
          </Markdown>
        </div>
      ) : null}
      {citations.length > 0 ? (
        <Sources>
          <SourcesTrigger label={t("sourcesUsed", { count: citations.length })} />
          <SourcesContent>
            {citations.map((c) => (
              <Source key={c.n} href={c.source_url} title={c.title ?? c.source_url} />
            ))}
          </SourcesContent>
        </Sources>
      ) : null}
      {linkResources.length > 0 ? (
        <div className="grid gap-1">
          <span className="text-muted-foreground text-[11px]">{t("toolLinks")}</span>
          <ul className="grid gap-1">
            {linkResources.map((r, idx) => (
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
