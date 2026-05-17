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

type PlaygroundSession = {
  sessionId: string;
  regenerate: () => void;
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
    setSessionId((current) => (current ? current : crypto.randomUUID()));
  }, []);

  const regenerate = useCallback(() => {
    setSessionId(crypto.randomUUID());
  }, []);

  const value = useMemo<PlaygroundSession>(
    () => ({ sessionId, regenerate }),
    [sessionId, regenerate],
  );

  return (
    <PlaygroundSessionContext.Provider value={value}>{children}</PlaygroundSessionContext.Provider>
  );
}

export function usePlaygroundSession(): PlaygroundSession | null {
  return useContext(PlaygroundSessionContext);
}
