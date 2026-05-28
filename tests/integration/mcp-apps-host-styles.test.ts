/**
 * Host-style sync for MCP App views (src/mcp-apps/shared/host-styles.ts).
 * `syncHostStyles` adopts the host's theme + CSS variables + fonts so widgets
 * match Claude Desktop (etc.) instead of shipping a Ladan palette. It applies
 * the initial host context on connect and re-applies on `hostcontextchanged`.
 *
 * The SDK apply helpers operate on the global `document.documentElement`; the
 * test env is node, so we install a JSDOM document for the duration.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";
import type { McpUiHostContext } from "@modelcontextprotocol/ext-apps";

import { syncHostStyles, type StyledHost } from "@/mcp-apps/shared/host-styles";

let restore: () => void;

beforeEach(() => {
  const dom = new JSDOM(`<!doctype html><html><body></body></html>`);
  const prevDoc = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = dom.window.document;
  restore = () => {
    (globalThis as { document?: unknown }).document = prevDoc;
  };
});

afterEach(() => restore());

function fakeHost(context: McpUiHostContext | undefined) {
  const listeners: Array<(ctx: McpUiHostContext) => void> = [];
  const host: StyledHost = {
    getHostContext: () => context,
    addEventListener: (_event, handler) => listeners.push(handler),
  };
  return { host, emit: (ctx: McpUiHostContext) => listeners.forEach((fn) => fn(ctx)) };
}

const root = () => document.documentElement;

describe("syncHostStyles", () => {
  it("applies the host theme and CSS variables on connect", () => {
    const { host } = fakeHost({
      theme: "dark",
      styles: { variables: { "--color-text-primary": "#eee" } },
    } as McpUiHostContext);

    syncHostStyles(host);

    expect(root().getAttribute("data-theme")).toBe("dark");
    expect(root().style.getPropertyValue("--color-text-primary")).toBe("#eee");
  });

  it("re-applies when the host context changes (theme toggle)", () => {
    const { host, emit } = fakeHost({ theme: "light" } as McpUiHostContext);
    syncHostStyles(host);
    expect(root().getAttribute("data-theme")).toBe("light");

    emit({ theme: "dark" } as McpUiHostContext);
    expect(root().getAttribute("data-theme")).toBe("dark");
  });

  it("no-ops when the host provides no context", () => {
    const { host } = fakeHost(undefined);
    expect(() => syncHostStyles(host)).not.toThrow();
    expect(root().getAttribute("data-theme")).toBeNull();
  });
});
