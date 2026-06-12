"use client";

/**
 * Global operator-chat state, provided from the app layout so it survives
 * client navigations. Holds:
 *
 *   - widget UI state (`open`, `size`) — persisted in localStorage so the chat
 *     stays where the operator left it across pages and reloads;
 *   - the active `mode` — `admin` (management MCP tools under the operator's
 *     own session) vs `impersonation` (a grant's effective scope);
 *   - the page-registered impersonation `target`: the grant detail page mounts
 *     a registrar that publishes its grant + selected endpoint + live
 *     playground session here, which is what makes the mode switch appear;
 *   - a counter for pages that mount their own page-local chat launcher pill
 *     (MCP-server detail, completion-endpoint try), so the global corner panel
 *     anchors above that pill instead of covering it;
 *   - a ref to the topbar launcher button, so the widget can return focus to
 *     it when the panel closes (WCAG 2.4.3).
 *
 * `mode` is intentionally NOT persisted — impersonation only exists while a
 * grant page is mounted.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import type { PlaygroundSession } from "../playground-session-context";

export type GlobalChatTarget = {
  kind: "grant";
  apiKeyId: string;
  grantName: string;
  /** The grant page's currently selected endpoint (a grant can reach several). */
  endpointSlug: string;
  /**
   * The page's live playground-session value. Bridged into the impersonation
   * panel so chat tool calls refresh the page's files panel and the page's
   * Reset clears the chat conversation.
   */
  session: PlaygroundSession;
};

export type GlobalChatSize = "corner" | "expanded";
export type GlobalChatMode = "admin" | "impersonation";

type GlobalChatContextValue = {
  open: boolean;
  setOpen: (v: boolean) => void;
  size: GlobalChatSize;
  setSize: (v: GlobalChatSize) => void;
  mode: GlobalChatMode;
  setMode: (v: GlobalChatMode) => void;
  target: GlobalChatTarget | null;
  registerTarget: (t: GlobalChatTarget) => void;
  unregisterTarget: (apiKeyId: string) => void;
  /** Page-local launcher mounted — returns the unregister cleanup. */
  registerPageLauncher: () => () => void;
  pageLauncherActive: boolean;
  /** Attached by the topbar launcher button; focused by the widget on close. */
  launcherRef: RefObject<HTMLButtonElement | null>;
};

const GlobalChatContext = createContext<GlobalChatContextValue | null>(null);

const STORAGE_KEY = "ladan:global-chat";

export function GlobalChatProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [size, setSize] = useState<GlobalChatSize>("corner");
  const [mode, setMode] = useState<GlobalChatMode>("admin");
  const [target, setTarget] = useState<GlobalChatTarget | null>(null);
  const [launcherCount, setLauncherCount] = useState(0);
  const launcherRef = useRef<HTMLButtonElement | null>(null);

  // Hydrate UI state from localStorage post-mount (SSR renders closed), and
  // only start writing it back after hydration so the defaults don't clobber a
  // stored state on first render.
  const hydratedRef = useRef(false);
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const stored = JSON.parse(raw) as { open?: unknown; size?: unknown };
        // eslint-disable-next-line react-hooks/set-state-in-effect -- post-mount hydration from localStorage
        if (typeof stored.open === "boolean") setOpen(stored.open);
        if (stored.size === "corner" || stored.size === "expanded") setSize(stored.size);
      }
    } catch {
      // Corrupt/unavailable storage — keep defaults.
    }
    hydratedRef.current = true;
  }, []);
  useEffect(() => {
    if (!hydratedRef.current) return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ open, size }));
    } catch {
      // Storage full/unavailable — state just won't persist.
    }
  }, [open, size]);

  // Last-write-wins: only one grant page is mounted at a time, but on remounts
  // (endpoint switch re-keys the page provider) the new registration may land
  // before the old cleanup — the apiKeyId guard makes either order safe.
  const registerTarget = useCallback((t: GlobalChatTarget) => {
    setTarget(t);
  }, []);
  const unregisterTarget = useCallback((apiKeyId: string) => {
    setTarget((cur) => (cur && cur.apiKeyId === apiKeyId ? null : cur));
  }, []);

  // Drop to admin mode when the impersonation target is gone (operator
  // navigated off the grant page). Done in an effect rather than inside
  // `unregisterTarget` so an unregister+register pair in the same commit (the
  // page's endpoint switch) never flips the mode — the null target is never
  // rendered in that case.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional post-commit sync: must NOT run during the unregister+register commit of an endpoint switch
    if (!target && mode === "impersonation") setMode("admin");
  }, [target, mode]);

  const registerPageLauncher = useCallback(() => {
    setLauncherCount((c) => c + 1);
    return () => setLauncherCount((c) => c - 1);
  }, []);

  const value = useMemo<GlobalChatContextValue>(
    () => ({
      open,
      setOpen,
      size,
      setSize,
      mode,
      setMode,
      target,
      registerTarget,
      unregisterTarget,
      registerPageLauncher,
      pageLauncherActive: launcherCount > 0,
      launcherRef,
    }),
    [
      open,
      size,
      mode,
      target,
      registerTarget,
      unregisterTarget,
      registerPageLauncher,
      launcherCount,
    ],
  );

  return <GlobalChatContext.Provider value={value}>{children}</GlobalChatContext.Provider>;
}

/** Null when no provider is mounted (e.g. outside the app layout) — callers no-op. */
export function useGlobalChat(): GlobalChatContextValue | null {
  return useContext(GlobalChatContext);
}
