"use client";

/**
 * Chat preview for the MCP server playground. Wires an operator-picked
 * completion model to the server's tools (via `/api/mcp-playground/chat`) so
 * the operator can see how a real LLM host drives the server — which tool the
 * model picks from a natural question, and the synthesized answer. This is
 * what validates the tool *descriptions*, which the per-tool Test dialog can't.
 *
 * Shares the page's `PlaygroundSessionContext` session id, so files ingested
 * via the staging/files panels are reachable from the chat too.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import {
  ArrowDown,
  Check,
  ChevronRight,
  Copy,
  ListChecks,
  Loader2,
  Paperclip,
  RotateCcw,
  Send,
  Wrench,
  X,
} from "lucide-react";

import { Link } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Markdown } from "@/components/ui/markdown";
import { Textarea } from "@/components/ui/textarea";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { usePlaygroundSession } from "@/app/[locale]/(app)/_components/playground-session-context";
import { uploadToStagingAction } from "@/app/actions/tool-playground";
import type { StagedUploadPublic } from "@/lib/files/staged-files";
import type { ElicitationUIData } from "@/lib/mcp/chat/elicitation-ui";
import type { PlanUIData } from "@/lib/mcp/chat/plan-ui";
import { PlaygroundElicitationForm, type ElicitationAnswer } from "./playground-elicitation-form";

export type PlaygroundChatModelOption = { id: string; name: string };

export function PlaygroundChatPanel({
  serverSlug,
  completionModels,
  apiKeyId,
}: {
  serverSlug: string;
  completionModels: PlaygroundChatModelOption[];
  /** When set, the chat runs under this Access grant's effective scope (collection + capability ceiling). */
  apiKeyId?: string;
}) {
  const t = useTranslations("McpServers.chat");
  const tReset = useTranslations("McpServers.playground.resetConfirm");
  const locale = useLocale();
  const session = usePlaygroundSession();
  const sessionId = session?.sessionId ?? "";

  const [modelId, setModelId] = useState<string>(completionModels[0]?.id ?? "");
  const [input, setInput] = useState("");
  // Files the operator attached: staged via the generic /api/uploads tier, then
  // handed to the model as URLs so IT ingests them via the server's own tool —
  // mirroring how a real MCP host piggybacks on Ladan for temp uploads. We never
  // ingest server-side here.
  const [attachments, setAttachments] = useState<StagedUploadPublic[]>([]);
  const [uploading, setUploading] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  // Resolved elicitation prompts: id → human summary ("" = declined). Drives the
  // form's answered state so it locks once the operator responds.
  const [answeredElicitations, setAnsweredElicitations] = useState<Record<string, string>>({});
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const threadRef = useRef<HTMLDivElement | null>(null);
  const seenToolCallsRef = useRef<Set<string>>(new Set());
  // Whether we're currently following the bottom of the thread. This is an
  // *intent* flag, not a per-frame measurement: user input (wheel/touch) flips
  // it off when the user scrolls away (so streaming tokens stop pinning them
  // down) and a scroll back to the bottom flips it on. Submitting re-arms it.
  // The ref is the hot-path source of truth (read synchronously by the pin
  // effect); `following` mirrors it only to drive the jump-to-bottom pill.
  const stickToBottomRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const lastTouchYRef = useRef(0);
  // Drives the jump-to-bottom pill. Deliberately *decoupled* from the follow
  // flag and given a wide hysteresis band (show >120px, hide <64px — see the
  // scroll handler) so it never toggles while the user lingers a few px off the
  // bottom. Tying it to the follow flag is what made it flicker there.
  const [showJump, setShowJump] = useState(false);

  // Lazy useState holds one stable transport instance for the component's life
  // (the body is static; per-request fields go through sendMessage's `body`).
  const [transport] = useState(() => new DefaultChatTransport({ api: "/api/mcp-playground/chat" }));
  const { messages, sendMessage, setMessages, stop, status, error, clearError } = useChat({
    transport,
  });

  const clearConversation = useCallback(() => {
    void stop();
    setMessages([]);
    setInput("");
    setAttachments([]);
    setAnsweredElicitations({});
    seenToolCallsRef.current.clear();
    clearError();
  }, [stop, setMessages, clearError]);

  // Answer an elicitation prompt the server raised mid-stream. Optimistically
  // locks the form, then POSTs to the elicit route which unblocks the parked
  // server-side roundtrip so the tool result flows back into the stream.
  const answerElicitation = useCallback(
    async (data: ElicitationUIData, answer: ElicitationAnswer) => {
      const summary =
        answer.action === "accept"
          ? answer.content.choice
            ? (data.options.find((o) => o.value === answer.content.choice)?.label ??
              answer.content.choice)
            : (answer.content.other ?? "")
          : "";
      setAnsweredElicitations((prev) => ({ ...prev, [data.elicitationId]: summary }));
      try {
        await fetch("/api/mcp-playground/elicit", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            sessionId,
            elicitationId: data.elicitationId,
            action: answer.action,
            ...(answer.action === "accept" ? { content: answer.content } : {}),
          }),
        });
      } catch {
        toast.error(t("elicitFailed"));
      }
    },
    [sessionId, t],
  );

  // The shared session id is the single reset point: when it changes (the bar's
  // or the chat's Reset button regenerated it), wipe the conversation too.
  const prevSessionIdRef = useRef(sessionId);
  useEffect(() => {
    if (prevSessionIdRef.current && sessionId && prevSessionIdRef.current !== sessionId) {
      clearConversation();
    }
    prevSessionIdRef.current = sessionId;
  }, [sessionId, clearConversation]);

  // Flip the follow flag from *user input*, not a measured distance. wheel/touch
  // events are never produced by our own programmatic scrollTop writes, so an
  // upward gesture unsticks on the very first tick instead of racing (and losing
  // to) the per-token snap-to-bottom — which is why a slow scroll-up used to get
  // eaten. The scroll listener only ever re-sticks (when the user returns to the
  // bottom); its decreased-scrollTop branch is the fallback unstick for keyboard
  // and scrollbar input, unambiguous because programmatic writes only scroll down.
  useEffect(() => {
    const el = threadRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY < 0) stickToBottomRef.current = false;
    };
    const onTouchStart = (e: TouchEvent) => {
      lastTouchYRef.current = e.touches[0]?.clientY ?? 0;
    };
    const onTouchMove = (e: TouchEvent) => {
      const y = e.touches[0]?.clientY ?? 0;
      if (y > lastTouchYRef.current) stickToBottomRef.current = false; // finger down = scrolling up
      lastTouchYRef.current = y;
    };
    const onScroll = () => {
      const st = el.scrollTop;
      const distance = el.scrollHeight - st - el.clientHeight;
      if (st < lastScrollTopRef.current - 1) {
        stickToBottomRef.current = false; // keyboard / scrollbar moved up
      } else if (distance < 24) {
        stickToBottomRef.current = true; // returned to the bottom → follow again
      }
      lastScrollTopRef.current = st;
      // Wide gap between these two thresholds = no toggling while hovering near
      // the bottom; in the 64–120px dead band the pill keeps its current state.
      if (distance > 120) setShowJump(true);
      else if (distance < 64) setShowJump(false);
    };
    el.addEventListener("wheel", onWheel, { passive: true });
    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: true });
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("scroll", onScroll);
    };
  }, []);

  // Keep the thread pinned to the bottom as content streams in, but only while
  // we're following — don't yank the user down if they've scrolled up to read
  // an earlier message or a tool's output. Re-sync lastScrollTop so the scroll
  // event this triggers isn't misread as a user moving up.
  useEffect(() => {
    const el = threadRef.current;
    if (!el || !stickToBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
    lastScrollTopRef.current = el.scrollTop;
  }, [messages, status]);

  // Refresh the shared Files panel as soon as *any* tool call finishes (not at
  // turn end) — a tool like `ingest_urls` adds a file to the session mid-stream,
  // before the model writes its final answer, so it should appear immediately.
  useEffect(() => {
    let newlyFinished = false;
    for (const m of messages) {
      if (m.role !== "assistant") continue;
      for (const p of m.parts) {
        if (
          p.type === "dynamic-tool" &&
          (p.state === "output-available" || p.state === "output-error") &&
          !seenToolCallsRef.current.has(p.toolCallId)
        ) {
          seenToolCallsRef.current.add(p.toolCallId);
          newlyFinished = true;
        }
      }
    }
    if (newlyFinished) session?.bumpFiles();
  }, [messages, session]);

  if (completionModels.length === 0) {
    return (
      <EmptyState
        icon={<Wrench />}
        size="sm"
        title={t("noModelsTitle")}
        description={t("noModelsDescription")}
        primaryAction={
          <Button size="sm" render={<Link href="/providers" />}>
            {t("noModelsCta")}
          </Button>
        }
      />
    );
  }

  const busy = status === "submitted" || status === "streaming";
  const canSend =
    (input.trim().length > 0 || attachments.length > 0) &&
    !!modelId &&
    !!sessionId &&
    !busy &&
    !uploading;

  async function onFilesSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    if (fileInputRef.current) fileInputRef.current.value = "";
    if (files.length === 0 || uploading) return;
    setUploading(true);
    try {
      for (const file of files) {
        const fd = new FormData();
        fd.set("file", file);
        const staged = await uploadToStagingAction(fd, apiKeyId);
        setAttachments((prev) => [...prev, staged]);
        // Surface it in the shared "Temp uploads" panel as soon as it's staged.
        session?.addStagedFiles([staged]);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("attachFailed"));
    } finally {
      setUploading(false);
    }
  }

  const canReset =
    messages.length > 0 || input.trim().length > 0 || attachments.length > 0 || !!error;

  // Copy the whole conversation — text + every tool call's input/output — as
  // markdown, so it can be pasted into another model/issue for debugging.
  async function copyContext() {
    try {
      await navigator.clipboard.writeText(buildChatContext(messages, serverSlug));
      toast.success(t("contextCopied"));
    } catch {
      toast.error(t("contextCopyFailed"));
    }
  }

  // Reset = full session reset (new id → clears chat, staged uploads, files).
  // Falls back to a local clear if somehow rendered without a session provider.
  function confirmReset() {
    if (session) session.regenerate();
    else clearConversation();
  }

  function submit() {
    if (!canSend) return;
    const typed = input.trim();
    const names = attachments.map((a) => a.name);
    // Visible bubble shows the typed text plus a compact 📎 filename line so the
    // thread records what was attached; the actionable URLs ride in `body`.
    const text = [typed, names.length ? `📎 ${names.join(", ")}` : ""].filter(Boolean).join("\n\n");
    const sentAttachments = attachments.map((a) => ({ name: a.name, url: a.url }));
    setInput("");
    setAttachments([]);
    // Sending always snaps back to and follows the bottom, even if the user had
    // scrolled up while reading the previous turn.
    stickToBottomRef.current = true;
    void sendMessage(
      { text },
      {
        body: {
          serverSlug,
          apiKeyId,
          sessionId,
          completionModelId: modelId,
          attachments: sentAttachments,
          locale,
        },
      },
    );
  }

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col gap-3">
      <div className="flex items-center gap-2">
        <Select value={modelId} onValueChange={(v) => setModelId((v as string) ?? "")}>
          <SelectTrigger size="sm" className="w-full">
            <SelectValue placeholder={t("modelPlaceholder")}>
              {(value: unknown) =>
                completionModels.find((m) => m.id === value)?.name ?? t("modelPlaceholder")
              }
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {completionModels.map((m) => (
              <SelectItem key={m.id} value={m.id}>
                {m.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-sm"
                variant="outline"
                onClick={copyContext}
                disabled={messages.length === 0}
                aria-label={t("copyContext")}
              >
                <Copy />
              </Button>
            }
          />
          <TooltipContent side="top">{t("copyContext")}</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-sm"
                variant="outline"
                onClick={() => setConfirmOpen(true)}
                disabled={!canReset}
                aria-label={t("reset")}
              >
                <RotateCcw />
              </Button>
            }
          />
          <TooltipContent side="top">{t("reset")}</TooltipContent>
        </Tooltip>
      </div>

      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={threadRef}
          className="bg-surface-1 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto rounded-lg border p-3"
        >
          {messages.length === 0 ? (
            <p className="text-muted-foreground m-auto max-w-xs text-center text-[12px] leading-snug">
              {t("threadEmpty")}
            </p>
          ) : (
            messages.map((m) => (
              <ChatMessage
                key={m.id}
                message={m}
                answeredElicitations={answeredElicitations}
                onAnswerElicitation={answerElicitation}
              />
            ))
          )}
          {status === "submitted" ? (
            <div className="text-muted-foreground flex items-center gap-2 text-[12px]">
              <Loader2 className="size-3.5 animate-spin" />
              {t("thinking")}
            </div>
          ) : null}
        </div>
        {/* Always mounted so it can animate in *and* out; hidden state is
            inert (no pointer events, untabbable) and faded/scaled/nudged down. */}
        <Button
          size="icon-sm"
          variant="secondary"
          aria-label={t("scrollToBottom")}
          aria-hidden={!showJump}
          tabIndex={showJump ? 0 : -1}
          onClick={() => {
            const el = threadRef.current;
            if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
            stickToBottomRef.current = true;
            setShowJump(false);
          }}
          className={cn(
            "absolute bottom-3 left-1/2 rounded-full shadow-md transition-all duration-200 ease-out motion-reduce:transition-none",
            showJump
              ? "-translate-x-1/2 translate-y-0 scale-100 opacity-100"
              : "pointer-events-none -translate-x-1/2 translate-y-1 scale-95 opacity-0",
          )}
        >
          <ArrowDown />
        </Button>
      </div>

      {error ? <p className="text-destructive text-[12px]">{t("streamError")}</p> : null}

      {attachments.length > 0 || uploading ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {attachments.map((a) => (
            <span
              key={a.id}
              className="border-border-subtle bg-surface-1 inline-flex max-w-[14rem] items-center gap-1.5 rounded-md border py-0.5 pr-1 pl-2 text-[12px]"
            >
              <Paperclip className="text-muted-foreground size-3 shrink-0" />
              <span className="truncate font-medium">{a.name}</span>
              <button
                type="button"
                onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== a.id))}
                aria-label={t("removeAttachment")}
                className="hover:text-foreground text-muted-foreground inline-flex size-4 shrink-0 items-center justify-center rounded"
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
          {uploading ? (
            <span className="text-muted-foreground inline-flex items-center gap-1.5 text-[12px]">
              <Loader2 className="size-3 animate-spin" />
              {t("attaching")}
            </span>
          ) : null}
        </div>
      ) : null}

      <input
        type="file"
        multiple
        ref={fileInputRef}
        className="sr-only"
        onChange={onFilesSelected}
        disabled={uploading}
      />
      <div className="flex items-end gap-2">
        <Button
          size="icon"
          variant="outline"
          onClick={() => fileInputRef.current?.click()}
          disabled={uploading || busy}
          aria-label={t("attach")}
          title={t("attach")}
        >
          <Paperclip />
        </Button>
        <Textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
          placeholder={t("inputPlaceholder")}
          rows={2}
          className="min-h-0 resize-none"
        />
        <Button size="icon" onClick={submit} disabled={!canSend} aria-label={t("send")}>
          {busy ? <Loader2 className="animate-spin" /> : <Send />}
        </Button>
      </div>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={tReset("title")}
        description={tReset("description")}
        confirmLabel={tReset("confirm")}
        cancelLabel={tReset("cancel")}
        onConfirm={confirmReset}
      />
    </div>
  );
}

type ChatUIMessage = ReturnType<typeof useChat>["messages"][number];
type ToolPart = Extract<ChatUIMessage["parts"][number], { type: "dynamic-tool" }>;

/** Serialize the conversation — text + every tool call's input/output — as markdown. */
function buildChatContext(messages: ChatUIMessage[], serverSlug: string): string {
  const fence = (lang: string, body: string) => `\`\`\`${lang}\n${body}\n\`\`\``;
  const json = (v: unknown) => fence("json", JSON.stringify(v ?? null, null, 2));
  const lines: string[] = [`# MCP playground context — ${serverSlug}`, ""];

  for (const m of messages) {
    const role = m.role === "user" ? "User" : m.role === "assistant" ? "Assistant" : m.role;
    const block: string[] = [];
    for (const part of m.parts) {
      if (part.type === "text") {
        const text = part.text.trim();
        if (text) block.push(text);
      } else if (part.type === "dynamic-tool") {
        const header = `**Tool call:** \`${part.title ?? part.toolName}\` (${part.state})`;
        const segs = [header, `Input:`, json(part.input)];
        if (part.state === "output-available") segs.push(`Output:`, json(part.output));
        else if (part.state === "output-error")
          segs.push(`Error:`, fence("", String(part.errorText ?? "")));
        block.push(segs.join("\n"));
      } else if (part.type === "data-elicitation") {
        block.push(`_[elicitation prompt]_`);
      } else if (part.type === "data-plan") {
        // The planning phase: the research tool calls it made (read-only) + the
        // plan it produced. Included so the copied context shows how it decided.
        const plan = (part as { data: PlanUIData }).data;
        const segs: string[] = ["**Plan**"];
        if (plan.steps.length > 0) {
          segs.push(plan.steps.map((s) => `- ${s.tool} (${s.state})`).join("\n"));
        }
        if (plan.plan.trim()) segs.push(plan.plan.trim());
        block.push(segs.join("\n\n"));
      }
    }
    if (block.length === 0) continue;
    lines.push(`## ${role}`, "", block.join("\n\n"), "");
  }

  return `${lines.join("\n").trim()}\n`;
}

function ChatMessage({
  message,
  answeredElicitations,
  onAnswerElicitation,
}: {
  message: ChatUIMessage;
  answeredElicitations: Record<string, string>;
  onAnswerElicitation: (data: ElicitationUIData, answer: ElicitationAnswer) => void;
}) {
  const t = useTranslations("McpServers.chat");
  const isUser = message.role === "user";
  // Surface when the assistant answered from its own knowledge without calling
  // a tool — important test feedback (tool descriptions/prompt didn't compel it,
  // or the model/provider can't tool-call). Tool calls precede the final text in
  // a step, so by the time text exists this check is reliable.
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
          // Render parts in order, but tie a run of consecutive tool calls
          // together with a short connector line under the icon column.
          const blocks: React.ReactNode[] = [];
          const parts = message.parts;
          // Between tool calls the AI SDK emits separators — `step-start` parts
          // and empty text parts. Treat both as non-rendering separators so a run
          // of tool calls stays one connected group (and the empty text blocks
          // don't add gaps).
          const isSeparator = (p: (typeof parts)[number] | undefined) =>
            p?.type === "step-start" || (p?.type === "text" && p.text.trim() === "");
          for (let i = 0; i < parts.length; ) {
            const part = parts[i];
            if (!part || isSeparator(part)) {
              i++;
              continue;
            }
            if (part.type === "text") {
              // User input isn't markdown (and carries the literal "📎 filename"
              // line); the assistant's answer is markdown — render it.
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
              const group: ToolPart[] = [];
              while (
                i < parts.length &&
                (parts[i]?.type === "dynamic-tool" || isSeparator(parts[i]))
              ) {
                const p = parts[i];
                if (p?.type === "dynamic-tool") group.push(p as ToolPart);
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
              // Server-raised elicitation prompt (e.g. ask_user) — render the
              // interactive form; the operator's answer unblocks the tool call.
              const data = (part as { data?: unknown }).data as ElicitationUIData;
              blocks.push(
                <PlaygroundElicitationForm
                  key={data.elicitationId ?? i}
                  data={data}
                  answered={answeredElicitations[data.elicitationId]}
                  onAnswer={onAnswerElicitation}
                />,
              );
              i++;
            } else if (part.type === "data-plan") {
              // The router decided this turn changes state, so it was planned
              // first — show the plan as a collapsible step above the answer.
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

function ToolCallStep({ part }: { part: ToolPart }) {
  const t = useTranslations("McpServers.chat");
  // Tool still executing while the model is producing / has just produced its
  // args; "done" once an output (or error) is back.
  const running = part.state === "input-streaming" || part.state === "input-available";
  // Colour by lifecycle: yellow while running → green on success → red on error.
  const tone =
    part.state === "output-error"
      ? { card: "border-destructive/30 bg-destructive/10", icon: "text-destructive" }
      : part.state === "output-available"
        ? { card: "border-success/30 bg-success-muted/40", icon: "text-success" }
        : { card: "border-warning/30 bg-warning-muted/40", icon: "text-warning" };

  // Compact by default: the box is one line (title + status) and expands to
  // reveal input/output. Collapsed-while-running also avoids the box jittering
  // as the args stream in.
  return (
    <Collapsible className={cn("w-full min-w-0 rounded-md border text-[12px]", tone.card)}>
      <CollapsibleTrigger className="group flex w-full items-center gap-2 px-2.5 py-1.5 text-left">
        {running ? (
          <Loader2 className={cn("size-3.5 shrink-0 animate-spin", tone.icon)} />
        ) : (
          <Wrench className={cn("size-3.5 shrink-0", tone.icon)} />
        )}
        {/* MCP human title, falling back to the machine name. */}
        <span className="min-w-0 truncate font-medium">{part.title ?? part.toolName}</span>
        <span className="text-muted-foreground ml-auto shrink-0">
          {running ? t("toolRunning") : t("toolDone")}
        </span>
        <ChevronRight className="text-muted-foreground size-3 shrink-0 transition-transform group-aria-expanded:rotate-90" />
      </CollapsibleTrigger>
      <CollapsibleContent className="grid gap-2 px-2.5 pb-2.5">
        {/* Wrap long unbreakable values (e.g. staged upload URLs) with break-all. */}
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

/**
 * Render a tool's output faithfully: the text blocks plus any `resource_link` /
 * `resource` blocks the server returned (the adapter shape is
 * `{ text, resources }`). Surfacing the links keeps the preview a true mirror of
 * what a real MCP host receives — and shows the reusable URIs a model can hand
 * to another tool. Falls back to raw rendering for any non-conforming shape.
 */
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
      {/* Wrap long unbreakable values (e.g. staged upload URLs) with break-all. */}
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
