/**
 * Wait budget for `get_transcript`'s `wait: true` long-poll. Shared with
 * `transcribe`, whose started-response embeds the computed cap so the model
 * knows what `wait` buys for this file. Kept in its own module so
 * `transcribe.ts` never imports `get-transcript.ts` (which imports
 * `TranscriptionCostEstimateSchema` back from `transcribe.ts` at module
 * top level — a cycle would hit the temporal dead zone).
 */
const WAIT_FLOOR_MS = 20_000;
const WAIT_CAP_MS = 110_000;
const WAIT_DEFAULT_MS = 60_000;

/**
 * How long `wait: true` is allowed to block for this file. ~1× realtime from
 * the probed duration (self-hosted Whisper on CPU runs near realtime; hosted
 * APIs are much faster, and the poll returns the moment the row flips, so
 * over-budgeting is free). The floor absorbs queue handoff on the
 * concurrency-1 file-ingest worker; the cap — not the estimate — bounds the
 * unbounded queue wait and stays under common 120s proxy/request limits.
 */
export function transcriptWaitBudgetMs(durationSeconds: number | null): number {
  if (durationSeconds == null) return WAIT_DEFAULT_MS;
  return Math.min(Math.max(durationSeconds * 1000, WAIT_FLOOR_MS), WAIT_CAP_MS);
}
