/**
 * DOM glue for the transcript-viewer MCP App. No SDK imports at module load so
 * it's unit-testable in jsdom; the host bridge is injected via
 * `attachTranscriptViewerApp`.
 *
 * Renders the `structuredContent` the `transcribe` tool returns — a header
 * (filename, language, duration) plus the time-coded segments. Each segment's
 * timestamp is a button that copies the `mm:ss` mark to the clipboard, so the
 * user can quickly cite a moment in the recording. No media URL is fabricated
 * (the audio bytes aren't exposed to the iframe).
 */

export const TRANSCRIBE_TOOL_NAME = "transcribe";

export type TranscriptSegmentView = { start: number; end: number; text: string };

type StructuredContent = {
  name?: string;
  language?: string | null;
  duration_seconds?: number | null;
  segments?: TranscriptSegmentView[];
};

/**
 * Minimal app-bridge surface this view needs — the subset of the
 * `@modelcontextprotocol/ext-apps` App we call. Kept local so the module has
 * no SDK import at load time (testable in jsdom). Mirrors search-results/view.
 */
export type TranscriptViewerHost = {
  ontoolresult?: (params: { structuredContent?: unknown }) => void;
  getDisplayData?: () => { structuredContent?: unknown } | undefined;
};

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** "73" → "1:13"; ">= 1h" → "1:01:13". */
export function formatTimestamp(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return hh > 0 ? `${hh}:${pad(mm)}:${pad(ss)}` : `${mm}:${pad(ss)}`;
}

function render(doc: Document, data: StructuredContent | undefined): void {
  const root = doc.getElementById("transcript");
  if (!root) return;
  const segments = data?.segments ?? [];

  const dur = data?.duration_seconds != null ? formatTimestamp(data.duration_seconds) : null;
  const header = `
    <div class="transcript__header">
      ${data?.name ? `<span class="transcript__title">${escapeHtml(data.name)}</span>` : ""}
      ${data?.language ? `<span class="transcript__badge">${escapeHtml(data.language)}</span>` : ""}
      ${dur ? `<span class="transcript__meta">${escapeHtml(dur)}</span>` : ""}
    </div>`;

  if (segments.length === 0) {
    root.innerHTML = `${header}<p class="transcript__empty">No transcript segments.</p>`;
    return;
  }

  const body = segments
    .map((seg) => {
      const ts = formatTimestamp(seg.start);
      return `
      <div class="seg">
        <button class="seg__ts" type="button" data-ts="${escapeHtml(ts)}">${escapeHtml(ts)}</button>
        <span class="seg__text">${escapeHtml(seg.text)}</span>
      </div>`;
    })
    .join("");

  root.innerHTML = `${header}<div class="transcript__segments">${body}</div>`;

  root.querySelectorAll<HTMLButtonElement>(".seg__ts").forEach((btn) => {
    btn.addEventListener("click", () => {
      const ts = btn.dataset.ts;
      if (!ts) return;
      // Copy the timestamp so the user can paste it as a citation. Clipboard
      // may be unavailable in some sandboxes — best-effort; the flash still shows.
      void doc.defaultView?.navigator?.clipboard?.writeText?.(ts).catch(() => {});
      btn.dataset.copied = "true";
    });
  });
}

export function attachTranscriptViewerApp(host: TranscriptViewerHost, doc: Document): void {
  host.ontoolresult = (params) => {
    render(doc, params.structuredContent as StructuredContent | undefined);
  };
  // Initial render from any already-present display data (host replay).
  const initial = host.getDisplayData?.();
  render(doc, initial?.structuredContent as StructuredContent | undefined);
}
