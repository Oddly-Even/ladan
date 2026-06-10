/**
 * Subtitle-format renderers for stored transcript segments. Pure functions
 * from `TranscriptSegment[]` (seconds, float) to SubRip (.srt) / WebVTT (.vtt)
 * file bodies — used by the MCP `transcribe` tool's `format` param. Renderers
 * never throw; callers guard the "no time-coded segments" case themselves.
 */
import type { TranscriptSegment } from "./extract";

/**
 * `HH:MM:SS<sep>mmm`. Derives everything from a single rounded millisecond
 * total so `0.9995s` becomes `00:00:01,000`, never `00:00:00,1000`.
 */
function formatSubtitleTimestamp(seconds: number, msSeparator: "," | "."): string {
  const totalMs = Math.max(0, Math.round(seconds * 1000));
  const ms = totalMs % 1000;
  const totalSeconds = (totalMs - ms) / 1000;
  const s = totalSeconds % 60;
  const m = Math.floor(totalSeconds / 60) % 60;
  const h = Math.floor(totalSeconds / 3600);
  const pad = (n: number, width: number) => String(n).padStart(width, "0");
  return `${pad(h, 2)}:${pad(m, 2)}:${pad(s, 2)}${msSeparator}${pad(ms, 3)}`;
}

/**
 * A blank line inside a cue terminates it prematurely in both SRT and VTT, so
 * collapse internal blank lines (single newlines are legal multi-line cues and
 * kept). Returns "" for whitespace-only text — those segments are skipped.
 */
function normalizeCueText(text: string): string {
  return text
    .replace(/\r/g, "")
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

type Cue = { start: number; end: number; text: string };

function renderableCues(segments: TranscriptSegment[]): Cue[] {
  return segments
    .map((s) => ({ start: s.start, end: s.end, text: normalizeCueText(s.text) }))
    .filter((c) => c.text.length > 0);
}

/** SubRip: 1-based index line, `HH:MM:SS,mmm --> HH:MM:SS,mmm`, blank line between cues. */
export function segmentsToSrt(segments: TranscriptSegment[]): string {
  return renderableCues(segments)
    .map(
      (c, i) =>
        `${i + 1}\n${formatSubtitleTimestamp(c.start, ",")} --> ${formatSubtitleTimestamp(c.end, ",")}\n${c.text}`,
    )
    .join("\n\n");
}

/** WebVTT: `WEBVTT` header, dot millisecond separator, index-less cues. */
export function segmentsToVtt(segments: TranscriptSegment[]): string {
  const cues = renderableCues(segments).map(
    (c) =>
      `${formatSubtitleTimestamp(c.start, ".")} --> ${formatSubtitleTimestamp(c.end, ".")}\n${c.text}`,
  );
  return cues.length === 0 ? "WEBVTT\n" : `WEBVTT\n\n${cues.join("\n\n")}`;
}
