"use client";

/**
 * Shared "try in chat" panel, backed by one of two preview routes:
 *
 *   - `mcp-playground` — the MCP server playground. Wires an operator-picked
 *     completion model + tool exposure to the server's tools (via
 *     `/api/mcp-playground/chat`) so the operator can see how a real LLM host
 *     drives the server — which tool the model picks from a natural question,
 *     and the synthesized answer. This is what validates the tool
 *     *descriptions*, which the per-tool Test dialog can't.
 *   - `completion-endpoint` — the chat-endpoint preview
 *     (`/api/completion-endpoints/{id}/preview-chat`). The endpoint's model and
 *     grant scope are pinned server-side, so there is no model or exposure
 *     picker; the preview mirrors exactly what the public endpoint serves.
 *
 * Shares the page's `PlaygroundSessionContext` session id, so files ingested
 * via the staging/files panels are reachable from the chat too. The thread +
 * composer are the shared `ChatThread` / `ChatComposer`; this panel adds the
 * pickers, copy/reset, and the session-context wiring.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Copy, RotateCcw, Wrench } from "lucide-react";

import { Link } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { usePlaygroundSession } from "@/app/[locale]/(app)/_components/playground-session-context";
import type { ElicitationUIData } from "@/lib/mcp/chat/elicitation-ui";
import type { PlanUIData } from "@/lib/mcp/chat/plan-ui";
import { ChatThread } from "@/app/[locale]/(app)/_components/chat-thread";
import { ChatComposer } from "@/app/[locale]/(app)/_components/chat-composer";
import { type ElicitationAnswer } from "./playground-elicitation-form";

export type PlaygroundChatModelOption = { id: string; name: string };

/**
 * Exposure choices the selector offers (mirrors the wire's `?tools=`).
 * `default` = no override (server default: discovery templates keep their
 * handshake, others flat).
 */
const EXPOSURE_CHOICES = ["default", "flat", "discovery", "code", "flat,code"] as const;
type ExposureChoice = (typeof EXPOSURE_CHOICES)[number];

/** i18n key segment per choice (keys can't contain the combo's comma). */
const EXPOSURE_LABEL_KEY: Record<ExposureChoice, string> = {
  default: "default",
  flat: "flat",
  discovery: "discovery",
  code: "code",
  "flat,code": "flatCode",
};

export type PlaygroundChatBackend =
  | {
      kind: "mcp-playground";
      serverSlug: string;
      completionModels: PlaygroundChatModelOption[];
      /** When set, the chat runs under this Access grant's effective scope (collection + capability ceiling). */
      apiKeyId?: string;
    }
  | { kind: "completion-endpoint"; endpointId: string };

export function PlaygroundChatPanel({
  backend,
  showExposure = true,
  emptyText,
}: {
  backend: PlaygroundChatBackend;
  /**
   * Hide the tool-exposure selector and always run the server-default exposure.
   * The global chat's admin (management) mode passes false — exposure is a
   * per-endpoint testing concern, noise for a platform-configuration chat.
   */
  showExposure?: boolean;
  /** Override the empty-thread copy (the global chat's admin mode). */
  emptyText?: string;
}) {
  const t = useTranslations("McpServers.chat");
  const tReset = useTranslations("McpServers.playground.resetConfirm");
  const tTry = useTranslations("CompletionEndpoints.tryPanel");
  const locale = useLocale();
  const session = usePlaygroundSession();
  const sessionId = session?.sessionId ?? "";

  const isMcp = backend.kind === "mcp-playground";
  const completionModels = isMcp ? backend.completionModels : [];
  const apiKeyId = isMcp ? backend.apiKeyId : undefined;
  const contextLabel = isMcp ? backend.serverSlug : backend.endpointId;

  const [modelId, setModelId] = useState<string>(completionModels[0]?.id ?? "");
  const [exposure, setExposure] = useState<ExposureChoice>("default");
  const [confirmOpen, setConfirmOpen] = useState(false);
  // Resolved elicitation prompts: id → human summary ("" = declined). Drives the
  // form's answered state so it locks once the operator responds.
  const [answeredElicitations, setAnsweredElicitations] = useState<Record<string, string>>({});
  const seenToolCallsRef = useRef<Set<string>>(new Set());

  // Lazy useState holds one stable transport instance for the component's life
  // (the body is static; per-request fields go through sendMessage's `body`).
  // The backend identity is fixed for a mounted panel — embedders re-key the
  // component when it changes.
  const [transport] = useState(
    () =>
      new DefaultChatTransport({
        api:
          backend.kind === "mcp-playground"
            ? "/api/mcp-playground/chat"
            : `/api/completion-endpoints/${backend.endpointId}/preview-chat`,
      }),
  );
  const { messages, sendMessage, setMessages, stop, status, error, clearError } = useChat({
    transport,
  });

  const clearConversation = useCallback(() => {
    void stop();
    setMessages([]);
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

  // A new exposure changes the wire surface mid-conversation AND would clash
  // with discovery's session-keyed loaded-set in Redis — start a fresh session
  // (which also clears the conversation via the session-id effect above).
  function changeExposure(next: ExposureChoice) {
    if (next === exposure) return;
    setExposure(next);
    if (session) session.regenerate();
    else clearConversation();
  }

  if (isMcp && completionModels.length === 0) {
    return (
      <EmptyState
        icon={<Wrench />}
        size="sm"
        title={t("noModelsTitle")}
        description={t("noModelsDescription")}
        primaryAction={
          <Button size="sm" nativeButton={false} render={<Link href="/providers" />}>
            {t("noModelsCta")}
          </Button>
        }
      />
    );
  }

  const busy = status === "submitted" || status === "streaming";
  const canReset = messages.length > 0 || !!error;

  // Copy the whole conversation — text + every tool call's input/output — as
  // markdown, so it can be pasted into another model/issue for debugging.
  async function copyContext() {
    try {
      await navigator.clipboard.writeText(buildChatContext(messages, contextLabel));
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

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col gap-3">
      <div className="flex items-center gap-2">
        {isMcp ? (
          <>
            <Select value={modelId} onValueChange={(v) => setModelId((v as string) ?? "")}>
              <SelectTrigger
                size="sm"
                className="min-w-0 flex-1"
                aria-label={t("modelPlaceholder")}
              >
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
            {showExposure ? (
              <Select
                value={exposure}
                onValueChange={(v) => changeExposure((v as ExposureChoice) ?? "default")}
              >
                <SelectTrigger size="sm" className="w-32 shrink-0" aria-label={t("exposureLabel")}>
                  <SelectValue>
                    {(value: unknown) =>
                      t(`exposure.${EXPOSURE_LABEL_KEY[(value as ExposureChoice) ?? "default"]}`)
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {EXPOSURE_CHOICES.map((c) => (
                    <SelectItem key={c} value={c}>
                      {t(`exposure.${EXPOSURE_LABEL_KEY[c]}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}
          </>
        ) : (
          <div className="min-w-0 flex-1" />
        )}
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

      <ChatThread
        messages={messages}
        status={status}
        emptyText={emptyText ?? (isMcp ? t("threadEmpty") : tTry("empty"))}
        answeredElicitations={answeredElicitations}
        onAnswerElicitation={answerElicitation}
      />

      {error ? (
        <p className="text-destructive text-[12px]">{isMcp ? t("streamError") : tTry("error")}</p>
      ) : null}

      {/* key=sessionId so a reset (new session id) clears the composer too. */}
      <ChatComposer
        key={sessionId}
        busy={busy}
        disabled={(isMcp && !modelId) || !sessionId}
        placeholder={isMcp ? undefined : tTry("placeholder")}
        apiKeyId={apiKeyId}
        onSend={(text, attachments) => {
          void sendMessage(
            { text },
            {
              // The preview-chat route resolves the endpoint's model + grant
              // server-side, so its body carries only the session + attachments.
              body: isMcp
                ? {
                    serverSlug: contextLabel,
                    apiKeyId,
                    sessionId,
                    completionModelId: modelId,
                    attachments,
                    locale,
                    ...(exposure === "default" ? {} : { exposure: exposure.split(",") }),
                  }
                : { sessionId, attachments },
            },
          );
        }}
        onStaged={(files) => session?.addStagedFiles(files)}
      />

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
