"use client";

/**
 * One-time, in-memory handoff of a freshly minted/rotated grant bearer from
 * the mint surface (create dialog, rotate button) to the connect panel.
 *
 * Deliberately NOT sessionStorage: the cleartext would sit there — readable
 * by any script on the origin and potentially written to disk by the browser
 * — until the operator happened to visit the grant page. A module-level Map
 * survives client-side navigation (same JS context) but is gone on reload or
 * tab close; if the operator hard-refreshes before the panel consumed it,
 * the bearer is simply lost and a rotate mints a new one — the same recovery
 * path the show-once contract already requires.
 */
const pending = new Map<string, string>();
const listeners = new Map<string, Set<(cleartext: string) => void>>();

export function stashBearer(apiKeyId: string, cleartext: string): void {
  const subs = listeners.get(apiKeyId);
  if (subs && subs.size > 0) {
    // A panel is already mounted (rotate-in-place) — deliver, never park.
    for (const cb of subs) cb(cleartext);
    return;
  }
  pending.set(apiKeyId, cleartext);
}

/** Consume the parked bearer (one-shot). */
export function takeBearer(apiKeyId: string): string | null {
  const value = pending.get(apiKeyId) ?? null;
  pending.delete(apiKeyId);
  return value;
}

/** Live delivery for a mounted panel; returns the unsubscribe. */
export function subscribeBearer(apiKeyId: string, cb: (cleartext: string) => void): () => void {
  let subs = listeners.get(apiKeyId);
  if (!subs) {
    subs = new Set();
    listeners.set(apiKeyId, subs);
  }
  subs.add(cb);
  return () => {
    subs.delete(cb);
    if (subs.size === 0) listeners.delete(apiKeyId);
  };
}
