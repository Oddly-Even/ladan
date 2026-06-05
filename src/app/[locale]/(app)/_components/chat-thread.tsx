"use client";

/**
 * Scrollable chat thread shared by the MCP-server playground and the
 * completion-endpoint preview. Owns the scroll-stick behaviour (follow the
 * bottom while streaming, but release when the user scrolls up) and the
 * jump-to-bottom pill. Renders messages via the shared `ChatMessage`.
 */
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import type { UIMessage } from "ai";
import { ArrowDown, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ChatMessage } from "./chat-message";
import type { ElicitationUIData } from "@/lib/mcp/chat/elicitation-ui";
import type { ElicitationAnswer } from "../mcp-servers/[slug]/_components/playground-elicitation-form";

export function ChatThread({
  messages,
  status,
  emptyText,
  answeredElicitations,
  onAnswerElicitation,
}: {
  messages: UIMessage[];
  /** useChat status — drives the thinking indicator + re-arming follow on send. */
  status: string;
  emptyText: string;
  answeredElicitations?: Record<string, string>;
  onAnswerElicitation?: (data: ElicitationUIData, answer: ElicitationAnswer) => void;
}) {
  const t = useTranslations("McpServers.chat");
  const threadRef = useRef<HTMLDivElement | null>(null);
  // Follow-the-bottom *intent* flag (read synchronously by the pin effect);
  // user wheel/touch/keyboard scroll-up releases it, returning to the bottom
  // re-arms it. `showJump` drives the pill with a wide hysteresis band.
  const stickToBottomRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const lastTouchYRef = useRef(0);
  const [showJump, setShowJump] = useState(false);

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

  // Pin to the bottom as content streams, but only while following.
  useEffect(() => {
    const el = threadRef.current;
    if (!el || !stickToBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
    lastScrollTopRef.current = el.scrollTop;
  }, [messages, status]);

  // A new turn (status → submitted) always snaps back to and follows the bottom.
  useEffect(() => {
    if (status === "submitted") stickToBottomRef.current = true;
  }, [status]);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={threadRef}
        className="bg-surface-1 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto rounded-lg border p-3"
      >
        {messages.length === 0 ? (
          <p className="text-muted-foreground m-auto max-w-xs text-center text-[12px] leading-snug">
            {emptyText}
          </p>
        ) : (
          messages.map((m) => (
            <ChatMessage
              key={m.id}
              message={m}
              answeredElicitations={answeredElicitations}
              onAnswerElicitation={onAnswerElicitation}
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
      {/* Always mounted so it can animate in *and* out; hidden state is inert. */}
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
  );
}
