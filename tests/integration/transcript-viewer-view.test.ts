/**
 * Unit-ish coverage for the transcript-viewer MCP App view glue. Runs the DOM
 * manipulation in jsdom with a fake host — no real App SDK / transport.
 */
import { JSDOM } from "jsdom";
import { beforeEach, describe, expect, it } from "vitest";
import {
  attachTranscriptViewerApp,
  formatTimestamp,
  type TranscriptViewerHost,
  type TranscriptSegmentView,
} from "@/mcp-apps/transcript-viewer/view";

let dom: JSDOM;
let doc: Document;
let clipboardCalls: string[];

beforeEach(() => {
  dom = new JSDOM(`<!doctype html><html><body><main id="transcript"></main></body></html>`);
  doc = dom.window.document;
  clipboardCalls = [];
  Object.defineProperty(dom.window.navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: (text: string) => {
        clipboardCalls.push(text);
        return Promise.resolve();
      },
    },
  });
});

describe("transcript-viewer view", () => {
  it("formats timestamps mm:ss and h:mm:ss", () => {
    expect(formatTimestamp(0)).toBe("0:00");
    expect(formatTimestamp(73)).toBe("1:13");
    expect(formatTimestamp(3673)).toBe("1:01:13");
  });

  it("renders header + segments and copies the timestamp on click", () => {
    const host: TranscriptViewerHost = {};
    attachTranscriptViewerApp(host, doc);
    const segments: TranscriptSegmentView[] = [
      { start: 0, end: 3, text: "Hej och välkommen." },
      { start: 3, end: 7, text: "Idag pratar vi om budgeten." },
    ];
    host.ontoolresult?.({
      structuredContent: {
        name: "council-meeting.mp3",
        language: "sv",
        duration_seconds: 7,
        segments,
      },
    });

    expect(doc.querySelector(".transcript__title")?.textContent).toBe("council-meeting.mp3");
    expect(doc.querySelector(".transcript__badge")?.textContent).toBe("sv");
    expect(doc.querySelectorAll(".seg").length).toBe(2);
    const firstTs = doc.querySelector<HTMLButtonElement>(".seg__ts");
    expect(firstTs?.textContent).toBe("0:00");

    firstTs?.click();
    expect(clipboardCalls).toEqual(["0:00"]);
    expect(firstTs?.dataset.copied).toBe("true");
  });

  it("renders an empty state when there are no segments", () => {
    const host: TranscriptViewerHost = {};
    attachTranscriptViewerApp(host, doc);
    host.ontoolresult?.({ structuredContent: { name: "x.mp3", segments: [] } });
    expect(doc.querySelector(".transcript__empty")?.textContent).toBe("No transcript segments.");
  });

  it("escapes HTML in segment text", () => {
    const host: TranscriptViewerHost = {};
    attachTranscriptViewerApp(host, doc);
    host.ontoolresult?.({
      structuredContent: { segments: [{ start: 0, end: 1, text: "<script>alert(1)</script>" }] },
    });
    const text = doc.querySelector(".seg__text");
    expect(text?.textContent).toBe("<script>alert(1)</script>");
    expect(text?.querySelector("script")).toBeNull();
  });
});
