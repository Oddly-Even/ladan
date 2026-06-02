/**
 * View-side glue for the clarify MCP App. `attachClarifyApp`
 * (src/mcp-apps/clarify/view.ts) renders a tool result's `structuredContent`
 * (question + options) as buttons, re-invokes the tool with `selected` when the
 * user picks, and renders a confirmed state. Unit-tested against a fake host +
 * jsdom — deterministic, no SDK, no browser.
 */
import { describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";

import { attachClarifyApp, CLARIFY_TOOL_NAME } from "@/mcp-apps/clarify/view";
import type { ClarifyHost } from "@/mcp-apps/clarify/view";

const QUESTION = "Which permit did you mean?";
const OPTIONS = [
  { label: "Parking permit", value: "parking", description: "On-street parking" },
  { label: "Building permit", value: "building" },
];

function setup(over: Partial<ClarifyHost> = {}) {
  const doc = new JSDOM(
    `<!doctype html><body><main id="clarify"><p class="clarify__waiting">…</p></main></body>`,
  ).window.document;
  const callServerTool = vi.fn().mockResolvedValue({
    structuredContent: {
      question: QUESTION,
      options: OPTIONS,
      allowOther: true,
      selected: "parking",
    },
  });
  const host: ClarifyHost = { callServerTool, ...over };
  attachClarifyApp(host, doc);
  return {
    doc,
    host,
    callServerTool,
    options: () => doc.querySelectorAll(".clarify-option"),
  };
}

describe("clarify view glue (attachClarifyApp)", () => {
  it("renders the question and one button per option, plus the Other field", () => {
    const { host, options, doc } = setup();
    host.ontoolresult!({
      structuredContent: { question: QUESTION, options: OPTIONS, allowOther: true },
    });

    expect(doc.querySelector(".clarify__question")?.textContent).toBe(QUESTION);
    expect(options()).toHaveLength(2);
    expect(doc.querySelector(".clarify-option__label")?.textContent).toBe("Parking permit");
    expect(doc.querySelector(".clarify-option__desc")?.textContent).toBe("On-street parking");
    expect(doc.getElementById("clarify-other")).not.toBeNull();
  });

  it("omits the Other field when allowOther is false", () => {
    const { host, doc } = setup();
    host.ontoolresult!({
      structuredContent: { question: QUESTION, options: OPTIONS, allowOther: false },
    });
    expect(doc.getElementById("clarify-other")).toBeNull();
  });

  it("re-invokes the tool with the chosen value when an option is clicked", () => {
    const { host, callServerTool, doc } = setup();
    host.ontoolresult!({
      structuredContent: { question: QUESTION, options: OPTIONS, allowOther: true },
    });

    (doc.querySelector(".clarify-option") as HTMLButtonElement).click();
    expect(callServerTool).toHaveBeenCalledWith({
      name: CLARIFY_TOOL_NAME,
      arguments: { question: QUESTION, options: OPTIONS, allowOther: true, selected: "parking" },
    });
  });

  it("sends the free-text answer from the Other field", () => {
    const { host, callServerTool, doc } = setup();
    host.ontoolresult!({
      structuredContent: { question: QUESTION, options: OPTIONS, allowOther: true },
    });

    (doc.getElementById("clarify-other") as HTMLInputElement).value = "  food truck permit  ";
    (doc.getElementById("clarify-other-submit") as HTMLButtonElement).click();
    expect(callServerTool).toHaveBeenCalledWith({
      name: CLARIFY_TOOL_NAME,
      arguments: {
        question: QUESTION,
        options: OPTIONS,
        allowOther: true,
        selected: "food truck permit",
      },
    });
  });

  it("renders the confirmed state (option label) when selected is present", () => {
    const { host, doc, options } = setup();
    host.ontoolresult!({
      structuredContent: {
        question: QUESTION,
        options: OPTIONS,
        allowOther: true,
        selected: "building",
      },
    });
    expect(options()).toHaveLength(0);
    expect(doc.querySelector(".clarify__chosen")?.textContent).toContain("Building permit");
    expect(doc.querySelector(".clarify__chosen-label")?.textContent).toBe("You chose:");
  });

  it("falls back to the raw value for a free-text (Other) answer in the confirmed state", () => {
    const { host, doc } = setup();
    host.ontoolresult!({
      structuredContent: {
        question: QUESTION,
        options: OPTIONS,
        allowOther: true,
        selected: "food truck permit",
      },
    });
    expect(doc.querySelector(".clarify__chosen")?.textContent).toContain("food truck permit");
  });

  it("localizes chrome strings from the host locale", () => {
    const { host, doc } = setup({ getHostContext: () => ({ locale: "sv-SE" }) });
    host.ontoolresult!({
      structuredContent: { question: QUESTION, options: OPTIONS, allowOther: true },
    });
    expect(doc.getElementById("clarify-other-submit")?.textContent).toBe("Skicka");
    host.ontoolresult!({
      structuredContent: {
        question: QUESTION,
        options: OPTIONS,
        allowOther: true,
        selected: "building",
      },
    });
    expect(doc.querySelector(".clarify__chosen-label")?.textContent).toBe("Du valde:");
  });
});
