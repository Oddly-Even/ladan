/**
 * Applies the host's theme, CSS style variables, and fonts to an MCP App view
 * so widgets adopt the host's look (Claude Desktop, etc.) instead of shipping
 * their own palette. Uses the official `@modelcontextprotocol/ext-apps`
 * helpers, which set `data-theme` + `color-scheme` on `<html>` and define the
 * documented `--color-*` / `--font-*` custom properties the app CSS consumes.
 *
 * Hosts that send no styles are fine: the app CSS falls back to `inherit` /
 * `transparent` / system fonts, so the widget still reads as a card rather than
 * raw form controls. Re-applies on `hostcontextchanged` (theme toggles).
 */
import {
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";
import type { McpUiHostContext } from "@modelcontextprotocol/ext-apps";

/** The slice of the SDK `App` this needs — kept minimal for testing. */
export type StyledHost = {
  getHostContext: () => McpUiHostContext | undefined;
  addEventListener: (
    event: "hostcontextchanged",
    handler: (context: McpUiHostContext) => void,
  ) => void;
};

export function applyHostContext(context: McpUiHostContext | undefined): void {
  if (!context) return;
  if (context.theme) applyDocumentTheme(context.theme);
  if (context.styles?.variables) applyHostStyleVariables(context.styles.variables);
  if (context.styles?.css?.fonts) applyHostFonts(context.styles.css.fonts);
}

export function syncHostStyles(app: StyledHost): void {
  app.addEventListener("hostcontextchanged", applyHostContext);
  applyHostContext(app.getHostContext());
}
