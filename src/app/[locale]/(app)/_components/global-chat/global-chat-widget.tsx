"use client";

/**
 * The global operator chat — a layout-mounted, admin-only floating chat that
 * replaces the grant page's local launcher. Two modes:
 *
 *   - **admin** (default, every page): the chat drives the management MCP
 *     server's tools under the operator's own session + RBAC role, so the
 *     platform can be configured conversationally;
 *   - **impersonation** (grant pages only): the chat runs under the registered
 *     grant's effective scope — exactly the old grant playground chat, sharing
 *     the page's playground session via `PlaygroundSessionBridge`.
 *
 * Both panels stay mounted and the inactive one is hidden, so switching modes
 * never wipes either conversation; the impersonation panel exists only while a
 * grant page keeps a target registered (navigating away discards that thread
 * and drops back to admin mode). Mounted in the persistent app layout, so the
 * admin thread survives client navigations.
 *
 * Three UI states, with `{open, size}` persisted in localStorage:
 * closed pill → corner panel → full-height side panel. The side panel is a
 * custom fixed element, NOT the Sheet primitive — Sheet is modal (focus trap +
 * scroll lock) and the chat must stay non-modal so the operator can keep
 * using the page while chatting. Portaled to <body> so `fixed` anchors to the
 * viewport (the page wrapper is animated/transformed). ⌘/Ctrl+J toggles it
 * (the command palette owns ⌘K).
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";
import { MessageCircle, PanelRight, PanelRightClose, X } from "lucide-react";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { PlaygroundSessionProvider, PlaygroundSessionBridge } from "../playground-session-context";
import { PlaygroundChatPanel, type PlaygroundChatModelOption } from "../playground-chat-panel";
import { useGlobalChat, type GlobalChatMode } from "./global-chat-context";

export function GlobalChatWidget({
  managementSlug,
  completionModels,
}: {
  /** Resolved slug of the management system endpoint (templateId "management"). */
  managementSlug: string;
  completionModels: PlaygroundChatModelOption[];
}) {
  const t = useTranslations("GlobalChat");
  const chat = useGlobalChat();
  const [hasOpened, setHasOpened] = useState(false);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const pillRef = useRef<HTMLButtonElement | null>(null);

  // Portal target only exists client-side; flip once on mount.
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMounted(true);
  }, []);

  const open = chat?.open ?? false;
  const setOpen = chat?.setOpen;

  // Mount the panels on first open, then only hide them (never unmount), so
  // both conversations survive minimize/restore — same pattern as the
  // page-local launcher.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- derive-once latch, not a render value
    if (open) setHasOpened(true);
  }, [open]);

  // ⌘/Ctrl+J toggles the chat (palette owns ⌘K).
  useEffect(() => {
    if (!setOpen) return;
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "j") {
        e.preventDefault();
        setOpen!(!open);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setOpen, open]);

  // Focus management: panel grabs focus when opened, pill gets it back on
  // close (WCAG 2.4.3). Skipped on the very first render of a restored-open
  // session so a reload doesn't steal focus from the page.
  const prevOpenRef = useRef<boolean | null>(null);
  useEffect(() => {
    const prev = prevOpenRef.current;
    prevOpenRef.current = open;
    if (prev === null || prev === open) return;
    if (open) panelRef.current?.focus();
    else pillRef.current?.focus();
  }, [open]);

  if (!mounted || !chat) return null;

  const { size, setSize, mode, setMode, target, pageLauncherActive } = chat;
  // The stored mode can briefly say "impersonation" while the target is being
  // swapped/cleared — render-side, no target always means admin.
  const activeMode: GlobalChatMode = target && mode === "impersonation" ? "impersonation" : "admin";
  const expanded = size === "expanded";

  return createPortal(
    <>
      {hasOpened ? (
        <div
          ref={panelRef}
          tabIndex={-1}
          role="complementary"
          aria-label={t("title")}
          onKeyDown={(e) => {
            // Scoped close: only fires while focus is inside the panel. Nested
            // dialogs (e.g. the chat's reset confirm) are portaled outside this
            // subtree, so their own Escape handling never reaches here.
            if (e.key === "Escape" && !e.defaultPrevented) {
              e.stopPropagation();
              chat.setOpen(false);
            }
          }}
          className={cn(
            "border-border bg-card fixed z-40 flex flex-col outline-none",
            expanded
              ? "inset-y-0 right-0 w-[560px] max-w-[calc(100vw-2rem)] border-l shadow-xl"
              : "ring-foreground/10 right-6 bottom-24 h-[36rem] max-h-[80vh] w-[420px] rounded-xl border shadow-lg ring-1",
            !open && "hidden",
          )}
        >
          <div className="border-border-subtle flex items-center justify-between gap-2 border-b px-4 py-2.5">
            <h3 className="min-w-0 truncate text-[14px] font-medium tracking-[-0.005em]">
              {t("title")}
            </h3>
            <div className="flex shrink-0 items-center gap-1">
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      onClick={() => setSize(expanded ? "corner" : "expanded")}
                      aria-label={expanded ? t("collapse") : t("expand")}
                    >
                      {expanded ? <PanelRightClose /> : <PanelRight />}
                    </Button>
                  }
                />
                <TooltipContent side="bottom">
                  {expanded ? t("collapse") : t("expand")}
                </TooltipContent>
              </Tooltip>
              <Button
                size="icon-sm"
                variant="ghost"
                onClick={() => chat.setOpen(false)}
                aria-label={t("close")}
              >
                <X />
              </Button>
            </div>
          </div>

          {target ? (
            <div className="border-border-subtle border-b px-4 py-2">
              <ButtonGroup aria-label={t("modeLabel")} className="w-full *:flex-1">
                <Button
                  size="sm"
                  variant={activeMode === "admin" ? "secondary" : "outline"}
                  aria-pressed={activeMode === "admin"}
                  onClick={() => setMode("admin")}
                >
                  {t("modeAdmin")}
                </Button>
                <Button
                  size="sm"
                  variant={activeMode === "impersonation" ? "secondary" : "outline"}
                  aria-pressed={activeMode === "impersonation"}
                  onClick={() => setMode("impersonation")}
                  className="min-w-0"
                >
                  <span className="truncate">
                    {t("modeImpersonation", { name: target.grantName })}
                  </span>
                </Button>
              </ButtonGroup>
            </div>
          ) : null}

          <div
            className={cn(
              "flex min-h-0 flex-1 flex-col overflow-hidden p-3",
              activeMode !== "admin" && "hidden",
            )}
          >
            <PlaygroundSessionProvider>
              <PlaygroundChatPanel
                key="admin"
                backend={{ kind: "mcp-playground", serverSlug: managementSlug, completionModels }}
                showExposure={false}
                emptyText={t("adminEmpty")}
              />
            </PlaygroundSessionProvider>
          </div>

          {target ? (
            <div
              className={cn(
                "flex min-h-0 flex-1 flex-col overflow-hidden p-3",
                activeMode !== "impersonation" && "hidden",
              )}
            >
              <PlaygroundSessionBridge value={target.session}>
                {/* Re-key per grant+endpoint: the panel's chat transport/backend
                    identity is fixed for a mounted panel. */}
                <PlaygroundChatPanel
                  key={`${target.apiKeyId}:${target.endpointSlug}`}
                  backend={{
                    kind: "mcp-playground",
                    serverSlug: target.endpointSlug,
                    apiKeyId: target.apiKeyId,
                    completionModels,
                  }}
                />
              </PlaygroundSessionBridge>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Bottom-right pill: launcher when closed, an X while the corner panel is
          open (the expanded panel has its own header close). Suppressed on pages
          that mount their own page-local launcher pill. */}
      {pageLauncherActive ? null : open ? (
        expanded ? null : (
          <button
            type="button"
            onClick={() => chat.setOpen(false)}
            aria-label={t("close")}
            className="bg-primary text-primary-foreground hover:bg-primary/90 fixed right-6 bottom-6 z-40 inline-flex size-12 items-center justify-center rounded-full shadow-lg transition-colors"
          >
            <X className="size-5" />
          </button>
        )
      ) : (
        <button
          ref={pillRef}
          type="button"
          onClick={() => chat.setOpen(true)}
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
