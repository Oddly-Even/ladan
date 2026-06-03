/**
 * Process-local registry that parks a server-side elicitation roundtrip until
 * the browser answers it. The playground chat runs the in-memory MCP client
 * server-side inside the streaming `/api/mcp-playground/chat` request, but the
 * human is in the browser — so when `ask_user` sends `elicitation/create`, the
 * client's request handler can't resolve synchronously. Instead it:
 *
 *   1. registers a pending promise here (keyed by session + elicitation id),
 *   2. the chat route emits a `data-elicitation` UI part carrying that id,
 *   3. the browser renders a form and POSTs the answer to
 *      `/api/mcp-playground/elicit`, which calls `resolvePendingElicitation`,
 *   4. the parked promise resolves → `elicitInput` resolves → the tool result
 *      flows back into the model's stream.
 *
 * Single-instance assumption (same as the route's `SESSIONS` map): the chat
 * stream and the answer POST share this in-process Map. Horizontal scaling
 * would need sticky routing or a shared store. A TTL backstop resolves a
 * never-answered elicitation as `cancel` so a stalled tool can't hang forever.
 */
import type { ElicitResult } from "@modelcontextprotocol/sdk/types.js";

type Pending = {
  resolve: (result: ElicitResult) => void;
  timer: ReturnType<typeof setTimeout>;
};

const PENDING = new Map<string, Pending>();

/** Backstop: an unanswered prompt resolves as `cancel` after this long. */
const ELICITATION_TTL_MS = 5 * 60 * 1000;

let counter = 0;
function nextElicitationId(): string {
  counter = (counter + 1) % Number.MAX_SAFE_INTEGER;
  return `el_${Date.now().toString(36)}_${counter.toString(36)}`;
}

function key(sessionId: string, elicitationId: string): string {
  return `${sessionId}:${elicitationId}`;
}

/**
 * Register a pending elicitation for `sessionId`. Returns the generated id (to
 * stamp on the UI part) and the promise the tool handler awaits. The promise
 * always settles: by `resolvePendingElicitation`, or as `cancel` on TTL.
 */
export function createPendingElicitation(sessionId: string): {
  elicitationId: string;
  promise: Promise<ElicitResult>;
} {
  const elicitationId = nextElicitationId();
  const k = key(sessionId, elicitationId);
  const promise = new Promise<ElicitResult>((resolve) => {
    const timer = setTimeout(() => {
      PENDING.delete(k);
      resolve({ action: "cancel" });
    }, ELICITATION_TTL_MS);
    // Don't keep the event loop alive on the timer alone.
    timer.unref?.();
    PENDING.set(k, { resolve, timer });
  });
  return { elicitationId, promise };
}

/**
 * Resolve a parked elicitation with the user's answer. Returns false if no
 * matching pending entry exists (already resolved, expired, or wrong id).
 */
export function resolvePendingElicitation(
  sessionId: string,
  elicitationId: string,
  result: ElicitResult,
): boolean {
  const k = key(sessionId, elicitationId);
  const pending = PENDING.get(k);
  if (!pending) return false;
  clearTimeout(pending.timer);
  PENDING.delete(k);
  pending.resolve(result);
  return true;
}
