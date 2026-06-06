"use client";

/**
 * Floating chat launcher for the playground — a bottom-right chat-bubble button
 * that opens a compact corner panel hosting the `PlaygroundChatPanel`. Mimics a
 * deployed website chatbot: the closest feel to "the end result" of consuming an
 * endpoint. Shared by the Access-grant playground (its primary home — pass
 * `apiKeyId` to run under the grant's effective scope) and the Endpoint detail.
 *
 * Rendered as a child of `PlaygroundSessionProvider` so the panel reads the
 * shared session id, and portaled into `document.body` so its `fixed`
 * positioning anchors to the viewport rather than an animated/transformed page
 * wrapper (a transformed ancestor would otherwise become its containing block
 * and pin it inside the centered content column). The portal preserves React
 * context, so both the session and i18n still reach the panel. The panel is
 * mounted on first open and then only hidden — never unmounted — so the
 * conversation and pending attachments survive minimize/restore (`useChat` state
 * lives inside the panel).
 */
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";
import { MessageCircle, X } from "lucide-react";

import { cn } from "@/lib/utils";
import { PlaygroundChatPanel, type PlaygroundChatModelOption } from "./playground-chat-panel";

export function PlaygroundChatLauncher({
  serverSlug,
  completionModels,
  apiKeyId,
}: {
  serverSlug: string;
  completionModels: PlaygroundChatModelOption[];
  /** When set, the chat runs under this Access grant's effective scope (forwarded to the panel). */
  apiKeyId?: string;
}) {
  const t = useTranslations("McpServers.chat");
  const [open, setOpen] = useState(false);
  const [hasOpened, setHasOpened] = useState(false);
  // Render into <body> so the `fixed` panel + bubble anchor to the viewport, not
  // to the animated `max-w-5xl` page wrapper — a transformed ancestor would
  // otherwise become their containing block and pin them to the centered column
  // instead of the bottom-right corner. Portal preserves React context (session,
  // i18n), so the shared PlaygroundSessionProvider still reaches the panel.
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    // Portal target (`document.body`) only exists client-side; flip once on mount.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMounted(true);
  }, []);

  function toggle() {
    setHasOpened(true);
    setOpen((v) => !v);
  }

  if (!mounted) return null;

  return createPortal(
    <>
      {hasOpened ? (
        <div
          className={cn(
            // Fixed height (capped to viewport) so the message thread fills the
            // panel instead of collapsing to content height.
            "border-border bg-card ring-foreground/10 fixed right-6 bottom-24 z-40 flex h-[34rem] max-h-[80vh] w-[400px] flex-col rounded-xl border shadow-lg ring-1",
            !open && "hidden",
          )}
        >
          <div className="border-border-subtle flex items-center justify-between border-b px-4 py-2.5">
            <h3 className="text-[14px] font-medium tracking-[-0.005em]">{t("widgetTitle")}</h3>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label={t("launcherClose")}
              className="hover:bg-muted text-muted-foreground hover:text-foreground inline-flex size-7 items-center justify-center rounded-md transition-colors"
            >
              <X className="size-4" />
            </button>
          </div>
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-3">
            <PlaygroundChatPanel
              serverSlug={serverSlug}
              apiKeyId={apiKeyId}
              completionModels={completionModels}
            />
          </div>
        </div>
      ) : null}

      {open ? (
        <button
          type="button"
          onClick={() => setOpen(false)}
          aria-label={t("launcherClose")}
          className="bg-primary text-primary-foreground hover:bg-primary/90 fixed right-6 bottom-6 z-40 inline-flex size-12 items-center justify-center rounded-full shadow-lg transition-colors"
        >
          <X className="size-5" />
        </button>
      ) : (
        // Extended pill (icon + label) so the affordance reads as "test the
        // server in a chat", not a bare unlabeled bubble.
        <button
          type="button"
          onClick={toggle}
          className="bg-primary text-primary-foreground hover:bg-primary/90 fixed right-6 bottom-6 z-40 inline-flex h-12 items-center gap-2 rounded-full pr-5 pl-4 text-[13px] font-medium shadow-lg transition-colors"
        >
          <MessageCircle className="size-5" />
          {t("launcherLabel")}
        </button>
      )}
    </>,
    document.body,
  );
}
