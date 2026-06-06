"use client";

/**
 * Renders a `data-elicitation` chat part — a question the MCP server raised
 * mid-tool-call via `elicitation/create` (e.g. `ask_user`). The operator answers
 * here exactly as a real elicitation-capable client would; the panel POSTs the
 * answer to `/api/mcp-playground/elicit`, which unblocks the server-side
 * roundtrip. Option buttons mirror the `ui://knowledge/ask_user` card so the two
 * surfaces feel the same.
 */
import { useState } from "react";
import { useTranslations } from "next-intl";
import { MessageCircleQuestion } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { ElicitationUIData } from "@/lib/mcp/chat/elicitation-ui";

export type ElicitationAnswer =
  | { action: "accept"; content: { choice?: string; other?: string } }
  | { action: "decline" };

export function PlaygroundElicitationForm({
  data,
  answered,
  onAnswer,
}: {
  data: ElicitationUIData;
  /** Resolved summary once answered (empty string = declined); undefined while open. */
  answered: string | undefined;
  onAnswer: (data: ElicitationUIData, answer: ElicitationAnswer) => void;
}) {
  const t = useTranslations("McpServers.chat");
  const [other, setOther] = useState("");

  if (answered !== undefined) {
    return (
      <div className="border-border-subtle bg-surface-1 text-muted-foreground rounded-md border px-3 py-2 text-[12px]">
        {answered ? (
          <>
            <span className="font-medium">{t("elicitAnswered")}</span> {answered}
          </>
        ) : (
          t("elicitDeclined")
        )}
      </div>
    );
  }

  const submitOther = () => {
    const value = other.trim();
    if (value) onAnswer(data, { action: "accept", content: { other: value } });
  };

  return (
    <div className="border-warning/30 bg-warning-muted/40 grid gap-2 rounded-md border p-2.5 text-[12px]">
      <p className="text-muted-foreground flex items-center gap-1.5 text-[11px]">
        <MessageCircleQuestion className="text-warning size-3.5 shrink-0" />
        {t("elicitHeading")}
      </p>
      <p className="font-medium whitespace-pre-wrap">{data.message}</p>
      {data.options.length > 0 ? (
        <div className="grid gap-1">
          {data.options.map((o) => (
            <Button
              key={o.value}
              variant="outline"
              size="sm"
              className="justify-start"
              onClick={() => onAnswer(data, { action: "accept", content: { choice: o.value } })}
            >
              {o.label}
            </Button>
          ))}
        </div>
      ) : null}
      {data.allowOther ? (
        <div className="flex items-center gap-2">
          <Input
            value={other}
            onChange={(e) => setOther(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                submitOther();
              }
            }}
            placeholder={t("elicitOtherPlaceholder")}
            className="h-8 text-[12px]"
          />
          <Button size="sm" disabled={!other.trim()} onClick={submitOther}>
            {t("elicitSubmitOther")}
          </Button>
        </div>
      ) : null}
      <Button
        variant="ghost"
        size="sm"
        className="justify-self-start"
        onClick={() => onAnswer(data, { action: "decline" })}
      >
        {t("elicitDecline")}
      </Button>
    </div>
  );
}
