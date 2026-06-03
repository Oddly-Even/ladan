/**
 * View-side glue for the ask_user MCP App. `attachAskUserApp`
 * (src/mcp-apps/ask-user/view.ts) renders a tool result's `structuredContent`
 * (question + options) as buttons, re-invokes the tool with `selected` when the
 * user picks, and renders a confirmed state. Unit-tested against a fake host +
 * jsdom — deterministic, no SDK, no browser.
 */
import { describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";

import { attachAskUserApp, ASK_USER_TOOL_NAME } from "@/mcp-apps/ask-user/view";
import type { AskUserHost } from "@/mcp-apps/ask-user/view";

const QUESTION = "Which permit did you mean?";
const OPTIONS = [
  { label: "Parking permit", value: "parking", description: "On-street parking" },
  { label: "Building permit", value: "building" },
];

function setup(over: Partial<AskUserHost> = {}) {
  const doc = new JSDOM(
    `<!doctype html><body><main id="ask_user"><p class="ask_user__waiting">…</p></main></body>`,
  ).window.document;
  const callServerTool = vi.fn().mockResolvedValue({
    structuredContent: {
      question: QUESTION,
      options: OPTIONS,
      allowOther: true,
      selected: "parking",
    },
  });
  const host: AskUserHost = { callServerTool, ...over };
  attachAskUserApp(host, doc);
  return {
    doc,
    host,
    callServerTool,
    options: () => doc.querySelectorAll(".ask_user-option"),
  };
}

describe("ask_user view glue (attachAskUserApp)", () => {
  it("renders the question and one button per option, plus the Other field", () => {
    const { host, options, doc } = setup();
    host.ontoolresult!({
      structuredContent: { question: QUESTION, options: OPTIONS, allowOther: true },
    });

    expect(doc.querySelector(".ask_user__question")?.textContent).toBe(QUESTION);
    expect(options()).toHaveLength(2);
    expect(doc.querySelector(".ask_user-option__label")?.textContent).toBe("Parking permit");
    expect(doc.querySelector(".ask_user-option__desc")?.textContent).toBe("On-street parking");
    expect(doc.getElementById("ask_user-other")).not.toBeNull();
  });

  it("omits the Other field when allowOther is false", () => {
    const { host, doc } = setup();
    host.ontoolresult!({
      structuredContent: { question: QUESTION, options: OPTIONS, allowOther: false },
    });
    expect(doc.getElementById("ask_user-other")).toBeNull();
  });

  it("re-invokes the tool with the chosen value when an option is clicked", () => {
    const { host, callServerTool, doc } = setup();
    host.ontoolresult!({
      structuredContent: { question: QUESTION, options: OPTIONS, allowOther: true },
    });

    (doc.querySelector(".ask_user-option") as HTMLButtonElement).click();
    expect(callServerTool).toHaveBeenCalledWith({
      name: ASK_USER_TOOL_NAME,
      arguments: { question: QUESTION, options: OPTIONS, allowOther: true, selected: "parking" },
    });
  });

  it("sends the free-text answer from the Other field", () => {
    const { host, callServerTool, doc } = setup();
    host.ontoolresult!({
      structuredContent: { question: QUESTION, options: OPTIONS, allowOther: true },
    });

    (doc.getElementById("ask_user-other") as HTMLInputElement).value = "  food truck permit  ";
    (doc.getElementById("ask_user-other-submit") as HTMLButtonElement).click();
    expect(callServerTool).toHaveBeenCalledWith({
      name: ASK_USER_TOOL_NAME,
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
    expect(doc.querySelector(".ask_user__chosen")?.textContent).toContain("Building permit");
    expect(doc.querySelector(".ask_user__chosen-label")?.textContent).toBe("You chose:");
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
    expect(doc.querySelector(".ask_user__chosen")?.textContent).toContain("food truck permit");
  });

  it("localizes chrome strings from the host locale", () => {
    const { host, doc } = setup({ getHostContext: () => ({ locale: "sv-SE" }) });
    host.ontoolresult!({
      structuredContent: { question: QUESTION, options: OPTIONS, allowOther: true },
    });
    expect(doc.getElementById("ask_user-other-submit")?.textContent).toBe("Skicka");
    host.ontoolresult!({
      structuredContent: {
        question: QUESTION,
        options: OPTIONS,
        allowOther: true,
        selected: "building",
      },
    });
    expect(doc.querySelector(".ask_user__chosen-label")?.textContent).toBe("Du valde:");
  });
});
