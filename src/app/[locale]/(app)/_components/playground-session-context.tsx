"use client";

/**
 * Per-page playground session context. Lets every TestToolButton +
 * ToolPlaygroundDialog on a server-detail page share the same
 * `Mcp-Session-Id`, so uploading via `upload_file` and then asking via
 * `qa` runs under one session (the only way to make the cross-tool flow
 * work — file ids issued under session A are forbidden in session B).
 *
 * Mounted by the server-detail page only. Dialogs use `usePlaygroundSession`
 * and fall back to a per-instance random UUID when no provider is in
 * scope (collection-exposure flow, etc.).
 *
 * The session id is generated on the client after mount (not in the
 * useState initializer) so server-rendered HTML and client hydration don't
 * disagree on the value.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { StagedUploadPublic } from "@/lib/files/staged-files";
import { randomUUID } from "@/lib/uuid";

export type PlaygroundSession = {
  sessionId: string;
  regenerate: () => void;
  /**
   * Bumped to ask session-scoped views (the Files panel) to re-fetch. The chat
   * widget bumps it when a turn finishes, so a file ingested by a tool there
   * shows up in the shared Files panel without a manual reload — the chat and
   * the per-tool playground run in the same session.
   */
  filesNonce: number;
  bumpFiles: () => void;
  /**
   * Temp uploads staged this visit (the `/api/uploads` tier) — shared so a file
   * attached in the chat shows up in the "Temp uploads" panel and vice versa.
   * Staging is server/session-agnostic and TTL'd, so this is just an in-memory
   * record of what was staged (there is no list-staged API).
   */
  stagedFiles: StagedUploadPublic[];
  addStagedFiles: (files: StagedUploadPublic[]) => void;
};

const PlaygroundSessionContext = createContext<PlaygroundSession | null>(null);

export function PlaygroundSessionProvider({ children }: { children: ReactNode }) {
  const [sessionId, setSessionId] = useState<string>("");

  useEffect(() => {
    // Run once on mount — generate the initial session id on the client
    // so SSR + hydration agree on an empty string, then the real value
    // lands after hydration. The setState-in-effect lint rule is correct
    // in general but this is a legitimate post-mount init: the alternative
    // patterns (useRef + version-bump, useSyncExternalStore) are strictly
    // worse for this use case.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSessionId((current) => (current ? current : randomUUID()));
  }, []);

  const [filesNonce, setFilesNonce] = useState(0);
  const bumpFiles = useCallback(() => setFilesNonce((n) => n + 1), []);

  const [stagedFiles, setStagedFiles] = useState<StagedUploadPublic[]>([]);
  const addStagedFiles = useCallback(
    (files: StagedUploadPublic[]) => setStagedFiles((prev) => [...files, ...prev]),
    [],
  );

  // Full reset: a fresh session id plus an empty staged list. The Files panel
  // re-fetches on the new id (→ empty), and the chat clears its conversation
  // when it sees the id change. This is what both "Reset" buttons trigger.
  const regenerate = useCallback(() => {
    setSessionId(randomUUID());
    setStagedFiles([]);
  }, []);

  const value = useMemo<PlaygroundSession>(
    () => ({ sessionId, regenerate, filesNonce, bumpFiles, stagedFiles, addStagedFiles }),
    [sessionId, regenerate, filesNonce, bumpFiles, stagedFiles, addStagedFiles],
  );

  return (
    <PlaygroundSessionContext.Provider value={value}>{children}</PlaygroundSessionContext.Provider>
  );
}

export function usePlaygroundSession(): PlaygroundSession | null {
  return useContext(PlaygroundSessionContext);
}

/**
 * Re-provides an existing session VALUE in a foreign subtree. The global chat
 * widget lives in the app layout (outside any page's provider), but its
 * impersonation panel must share the grant page's session so files ingested in
 * the chat show up in the page's staging/files panels (and the page's Reset
 * clears the chat). The page registers its live session value with the global
 * chat; this bridge injects it so `usePlaygroundSession` works unchanged.
 */
export function PlaygroundSessionBridge({
  value,
  children,
}: {
  value: PlaygroundSession;
  children: ReactNode;
}) {
  return (
    <PlaygroundSessionContext.Provider value={value}>{children}</PlaygroundSessionContext.Provider>
  );
}
