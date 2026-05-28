/**
 * View-side MCP Apps app-bridge contract. The HTML resource served by the
 * apps-demo tool embeds a vanilla-JS bridge that speaks the MCP Apps
 * postMessage protocol (SEP-1865). Here we mount that exact script in a
 * jsdom window and play the Host: drive the `ui/initialize` handshake,
 * push `ui/notifications/tool-result`, and answer a View-initiated
 * `tools/call`. This covers the bridge logic without a real browser — the
 * iframe pixel rendering (Playwright) is out of scope, see the
 * mcp-inspector-testing skill.
 */
import { describe, expect, it } from "vitest";
import { JSDOM, type DOMWindow } from "jsdom";

import {
  GREETING_APP_HTML,
  GREETING_APP_BRIDGE_SCRIPT,
  GREETING_TOOL_NAME,
  greetingFor,
} from "@/lib/mcp/tools/apps-demo";

type JsonRpcMessage = {
  jsonrpc: "2.0";
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: Record<string, unknown>;
};

type MountedApp = {
  window: DOMWindow;
  posted: JsonRpcMessage[];
  dispatch: (data: unknown) => void;
  message: () => string;
};

function mountApp(): MountedApp {
  // `outside-only` means jsdom won't auto-run the embedded <script>; we eval
  // the exact bridge source ourselves against a stubbed window.parent.
  const dom = new JSDOM(GREETING_APP_HTML, { runScripts: "outside-only" });
  const window = dom.window;
  const posted: JsonRpcMessage[] = [];
  Object.defineProperty(window, "parent", {
    value: { postMessage: (msg: JsonRpcMessage) => posted.push(msg) },
    configurable: true,
  });
  window.eval(GREETING_APP_BRIDGE_SCRIPT);
  return {
    window,
    posted,
    dispatch: (data: unknown) => window.dispatchEvent(new window.MessageEvent("message", { data })),
    message: () => window.document.getElementById("message")?.textContent ?? "",
  };
}

const initResult = (id: number): JsonRpcMessage => ({
  jsonrpc: "2.0",
  id,
  result: {
    protocolVersion: "2026-01-26",
    hostInfo: { name: "test-host", version: "1.0.0" },
    hostCapabilities: {},
  },
});

const toolResultNotification = (name: string): JsonRpcMessage => ({
  jsonrpc: "2.0",
  method: "ui/notifications/tool-result",
  params: {
    content: [{ type: "text", text: greetingFor(name) }],
    structuredContent: { name, greeting: greetingFor(name), greetedAt: "2026-05-28T00:00:00Z" },
  },
});

describe("apps-demo View bridge ↔ simulated host", () => {
  it("opens with a ui/initialize request and finishes the handshake", () => {
    const app = mountApp();

    const init = app.posted.find((m) => m.method === "ui/initialize");
    expect(init).toBeDefined();
    expect(init!.id).toBeTypeOf("number");
    expect((init!.params as { appInfo?: { name?: string } }).appInfo?.name).toBe(
      "apps-demo-greeting",
    );

    app.dispatch(initResult(init!.id!));

    expect(app.posted.some((m) => m.method === "ui/notifications/initialized")).toBe(true);
  });

  it("renders structuredContent from a tool-result notification", () => {
    const app = mountApp();
    app.dispatch(toolResultNotification("Ada"));
    expect(app.message()).toBe(greetingFor("Ada"));
  });

  it("shows a pending line on tool-input", () => {
    const app = mountApp();
    app.dispatch({
      jsonrpc: "2.0",
      method: "ui/notifications/tool-input",
      params: { arguments: { name: "Bo" } },
    });
    expect(app.message()).toContain("Bo");
  });

  it("calls the tool back via tools/call when the user clicks Greet", () => {
    const app = mountApp();
    const input = app.window.document.getElementById("name") as HTMLInputElement;
    input.value = "Cleo";
    (app.window.document.getElementById("greet") as HTMLButtonElement).click();

    const call = app.posted.find((m) => m.method === "tools/call");
    expect(call).toBeDefined();
    expect(call!.params).toEqual({ name: GREETING_TOOL_NAME, arguments: { name: "Cleo" } });

    // Host answers the View's request → the card re-renders.
    app.dispatch({
      jsonrpc: "2.0",
      id: call!.id,
      result: {
        content: [{ type: "text", text: greetingFor("Cleo") }],
        structuredContent: { name: "Cleo", greeting: greetingFor("Cleo"), greetedAt: "x" },
      },
    });
    expect(app.message()).toBe(greetingFor("Cleo"));
  });

  it("ignores non-JSON-RPC postMessages", () => {
    const app = mountApp();
    const before = app.posted.length;
    expect(() => app.dispatch({ hello: "world" })).not.toThrow();
    expect(app.posted.length).toBe(before);
    expect(app.message()).toBe("Waiting for greeting…");
  });
});
