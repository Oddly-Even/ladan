"use client";

/**
 * Null-rendering registrar the grant detail page mounts INSIDE its
 * `PlaygroundSessionProvider`: publishes the grant + selected endpoint + the
 * page's live session value to the global chat, which is what makes its
 * impersonation mode available. Unregisters on unmount (navigation away or
 * endpoint switch — the page re-keys the provider per endpoint slug).
 */
import { useEffect } from "react";
import { usePlaygroundSession } from "../playground-session-context";
import { useGlobalChat } from "./global-chat-context";

export function GlobalChatTargetRegistrar({
  apiKeyId,
  grantName,
  endpointSlug,
}: {
  apiKeyId: string;
  grantName: string;
  endpointSlug: string;
}) {
  const session = usePlaygroundSession();
  const chat = useGlobalChat();
  const registerTarget = chat?.registerTarget;
  const unregisterTarget = chat?.unregisterTarget;

  // `session` must be a dep: the page's Reset regenerates the session value, and
  // re-registering is how the bridged chat panel sees the new sessionId (its
  // sessionId-change effect then clears the conversation). Re-registers on
  // filesNonce/stagedFiles bumps too — a cheap setState, harmless.
  useEffect(() => {
    if (!session || !registerTarget || !unregisterTarget) return;
    registerTarget({ kind: "grant", apiKeyId, grantName, endpointSlug, session });
    return () => unregisterTarget(apiKeyId);
  }, [apiKeyId, grantName, endpointSlug, session, registerTarget, unregisterTarget]);

  return null;
}
