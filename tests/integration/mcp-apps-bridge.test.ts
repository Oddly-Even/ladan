/**
 * View-side MCP Apps coverage for the apps-demo greeting card, split two ways:
 *
 *  1. The DOM glue (`attachGreetingApp` in src/mcp-apps/greeting-card/view.ts)
 *     is unit-tested against a fake host: it renders structuredContent from
 *     tool-result, shows a pending line on tool-input, and calls the tool back
 *     via the host's `callServerTool` on click. Deterministic, no SDK.
 *
 *  2. A smoke test mounts the REAL bundled `App` (ext-apps SDK) in jsdom and
 *     asserts it connects — it sends `ui/initialize` to the host through the
 *     PostMessageTransport. This proves entry.ts wires + connects the SDK.
 *
 * The SDK's full protocol internals are covered upstream; iframe pixel
 * rendering (Playwright) is out of scope — see the mcp-inspector-testing skill.
 */
import { describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";

import { attachGreetingApp, greetingFrom, GREETING_TOOL_NAME } from "@/mcp-apps/greeting-card/view";
import type { GreetingHost } from "@/mcp-apps/greeting-card/view";
import { greetingFor, loadGreetingAppBundle } from "@/lib/mcp/tools/apps-demo";

const CARD_HTML = `<!doctype html><body><main>
  <p id="message">Waiting for greeting…</p>
  <input id="name" type="text" />
  <button id="greet" type="button"></button>
</main></body>`;

describe("greeting-card view glue (attachGreetingApp)", () => {
  function setup(callServerTool?: GreetingHost["callServerTool"]) {
    const doc = new JSDOM(CARD_HTML).window.document;
    const host: GreetingHost = {
      callServerTool: callServerTool ?? vi.fn().mockResolvedValue({ structuredContent: {} }),
    };
    attachGreetingApp(host, doc);
    return { doc, host, message: () => doc.getElementById("message")?.textContent ?? "" };
  }

  it("renders structuredContent.greeting from a tool-result", () => {
    const { host, message } = setup();
    host.ontoolresult!({ structuredContent: { greeting: greetingFor("Ada") } });
    expect(message()).toBe(greetingFor("Ada"));
  });

  it("shows a pending line on tool-input", () => {
    const { host, message } = setup();
    host.ontoolinput!({ arguments: { name: "Bo" } });
    expect(message()).toContain("Bo");
  });

  it("ignores a tool-result without a greeting", () => {
    const { host, message } = setup();
    host.ontoolresult!({ structuredContent: { other: 1 } });
    expect(message()).toBe("Waiting for greeting…");
  });

  it("calls the tool back and re-renders when Greet is clicked", async () => {
    const callServerTool = vi
      .fn()
      .mockResolvedValue({ structuredContent: { greeting: greetingFor("Cleo") } });
    const { doc, message } = setup(callServerTool);

    (doc.getElementById("name") as HTMLInputElement).value = "Cleo";
    (doc.getElementById("greet") as HTMLButtonElement).click();

    expect(callServerTool).toHaveBeenCalledWith({
      name: GREETING_TOOL_NAME,
      arguments: { name: "Cleo" },
    });
    await vi.waitFor(() => expect(message()).toBe(greetingFor("Cleo")));
  });

  it("greetingFrom extracts a string greeting or undefined", () => {
    expect(greetingFrom({ greeting: "hi" })).toBe("hi");
    expect(greetingFrom({ greeting: 1 })).toBeUndefined();
    expect(greetingFrom(undefined)).toBeUndefined();
  });
});

describe("greeting-card bundle (ext-apps App SDK) connects in jsdom", () => {
  it("sends ui/initialize through the PostMessageTransport on load", async () => {
    const dom = new JSDOM(CARD_HTML, { runScripts: "outside-only", url: "https://view.local" });
    const window = dom.window;
    const posted: Array<{ method?: string; params?: Record<string, unknown> }> = [];
    Object.defineProperty(window, "parent", {
      value: { postMessage: (msg: { method?: string }) => posted.push(msg) },
      configurable: true,
    });
    (window as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };

    window.eval(loadGreetingAppBundle());

    let init: { method?: string; params?: Record<string, unknown> } | undefined;
    await vi.waitFor(() => {
      init = posted.find((m) => m.method === "ui/initialize");
      expect(init, "bundle did not send ui/initialize").toBeDefined();
    });
    expect((init!.params as { appInfo?: { name?: string } }).appInfo?.name).toBe(
      "apps-demo-greeting",
    );
  });
});
