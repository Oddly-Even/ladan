/**
 * MCP Apps bundle smoke test: mounts a REAL bundled `App` (ext-apps SDK) in
 * jsdom and asserts it connects — it sends `ui/initialize` to the host through
 * the PostMessageTransport. This proves the shared entry.ts pattern wires +
 * connects the SDK for every app built by scripts/build-mcp-apps.ts (the
 * bundles share the same 4-line entry shape; two representatives cover the
 * pattern: one render-only app and the re-invoking tabular grid).
 *
 * Per-app DOM glue is covered by the dedicated view tests
 * (tabular-results-view / chart-view / ask-user-view / …). The SDK's full
 * protocol internals are covered upstream; iframe pixel rendering
 * (Playwright) is out of scope — see the mcp-inspector-testing skill.
 */
import { describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";

import { loadAppBundle } from "@/lib/mcp/apps/bundle";

async function mountBundle(app: string, mountId: string, mountApp: string) {
  const html = `<!doctype html><body><main id="${mountId}" data-mcp-app="${mountApp}"></main></body>`;
  const dom = new JSDOM(html, { runScripts: "outside-only", url: "https://view.local" });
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

  window.eval(loadAppBundle(app));

  let init: { method?: string; params?: Record<string, unknown> } | undefined;
  await vi.waitFor(() => {
    init = posted.find((m) => m.method === "ui/initialize");
    expect(init, `${app} bundle did not send ui/initialize`).toBeDefined();
  });
  return init!;
}

describe("MCP App bundles (ext-apps App SDK) connect in jsdom", () => {
  it("tabular-results sends ui/initialize with its app name", async () => {
    const init = await mountBundle(
      "tabular-results",
      "tabular-results",
      "knowledge/tabular_results",
    );
    expect((init.params as { appInfo?: { name?: string } }).appInfo?.name).toBe("tabular_results");
  });

  it("chart sends ui/initialize with its app name", async () => {
    const init = await mountBundle("chart", "chart", "knowledge/chart");
    expect((init.params as { appInfo?: { name?: string } }).appInfo?.name).toBe("create_chart");
  });
});
