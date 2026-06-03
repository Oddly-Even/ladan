/**
 * CSS for MCP App `ui://` views, inlined into each app's HTML wrapper.
 *
 * Widgets render inside the host's sandboxed iframe and adopt the *host's*
 * look, not a Ladan palette: colors, fonts, borders, and shadows come from the
 * documented `@modelcontextprotocol/ext-apps` style variables the host injects
 * (`--color-*`, `--font-*`, `--border-width-*`, `--shadow-*`; see
 * `syncHostStyles` in src/mcp-apps/shared/host-styles.ts). The spec defines no
 * spacing/radius scale, so layout chrome (padding, gap, radius) is fixed here.
 *
 * Every host value has a fallback so a host that sends no variables still gets
 * a card rather than raw form controls: `currentColor`-based `color-mix` for
 * borders/muted text (adapts to the inherited text color and `color-scheme`),
 * `transparent` backgrounds (shows the host surface through), and system fonts.
 */

/** Shared reset + body typography keyed to host text/background/font vars. */
export const APP_BASE_CSS = `
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
body {
  margin: 0;
  padding: 12px;
  font-family: var(--font-sans, system-ui, -apple-system, "Segoe UI", sans-serif);
  font-size: var(--font-text-md-size, 0.875rem);
  line-height: var(--font-text-md-line-height, 1.45);
  color: var(--color-text-primary, inherit);
  background: var(--color-background-primary, transparent);
}`.trim();

export const GREETING_APP_CSS = `
${APP_BASE_CSS}
#greeting-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
  border: var(--border-width-regular, 1px) solid
    var(--color-border-primary, color-mix(in srgb, currentColor 14%, transparent));
  border-radius: 12px;
  background: var(--color-background-secondary, transparent);
  box-shadow: var(--shadow-sm, none);
}
#message {
  margin: 0;
  font-size: var(--font-heading-sm-size, 1.0625rem);
  font-weight: var(--font-weight-semibold, 600);
}
.greeting-card__row { display: flex; gap: 8px; }
#name {
  flex: 1 1 auto;
  min-width: 0;
  padding: 8px 10px;
  font: inherit;
  color: var(--color-text-primary, inherit);
  background: var(--color-background-primary, transparent);
  border: var(--border-width-regular, 1px) solid
    var(--color-border-primary, color-mix(in srgb, currentColor 24%, transparent));
  border-radius: 8px;
}
#name::placeholder {
  color: var(--color-text-tertiary, color-mix(in srgb, currentColor 45%, transparent));
}
#name:focus-visible {
  outline: 2px solid var(--color-ring-primary, currentColor);
  outline-offset: 1px;
}
#greet {
  flex: 0 0 auto;
  padding: 8px 16px;
  font: inherit;
  font-weight: var(--font-weight-medium, 500);
  color: var(--color-text-inverse, var(--color-background-primary, #fff));
  background: var(--color-background-inverse, var(--color-text-primary, #111));
  border: none;
  border-radius: 8px;
  cursor: pointer;
}
#greet:hover { opacity: 0.9; }
#greet:focus-visible {
  outline: 2px solid var(--color-ring-primary, currentColor);
  outline-offset: 2px;
}`.trim();

export const SEARCH_RESULTS_APP_CSS = `
${APP_BASE_CSS}
#search-results { display: flex; flex-direction: column; gap: 8px; }
.result-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 100%;
  text-align: left;
  padding: 12px 14px;
  font: inherit;
  color: var(--color-text-primary, inherit);
  background: var(--color-background-secondary, transparent);
  border: var(--border-width-regular, 1px) solid
    var(--color-border-primary, color-mix(in srgb, currentColor 14%, transparent));
  border-radius: 10px;
  cursor: pointer;
}
.result-card:hover {
  background: var(--color-background-tertiary, color-mix(in srgb, currentColor 6%, transparent));
}
.result-card:focus-visible {
  outline: 2px solid var(--color-ring-primary, currentColor);
  outline-offset: 2px;
}
.result-title { font-weight: var(--font-weight-semibold, 600); }
.result-snippet {
  color: var(--color-text-secondary, color-mix(in srgb, currentColor 70%, transparent));
  font-size: var(--font-text-sm-size, 0.8125rem);
  line-height: var(--font-text-sm-line-height, 1.4);
}
#empty {
  margin: 0;
  color: var(--color-text-secondary, color-mix(in srgb, currentColor 70%, transparent));
}`.trim();

export const ASK_USER_APP_CSS = `
${APP_BASE_CSS}
#ask_user { display: flex; flex-direction: column; gap: 12px; }
.ask_user__question {
  margin: 0;
  font-size: var(--font-heading-sm-size, 1.0625rem);
  font-weight: var(--font-weight-semibold, 600);
}
.ask_user__options { display: flex; flex-direction: column; gap: 8px; }
.ask_user-option {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 100%;
  text-align: left;
  padding: 12px 14px;
  font: inherit;
  color: var(--color-text-primary, inherit);
  background: var(--color-background-secondary, transparent);
  border: var(--border-width-regular, 1px) solid
    var(--color-border-primary, color-mix(in srgb, currentColor 14%, transparent));
  border-radius: 10px;
  cursor: pointer;
}
.ask_user-option:hover {
  background: var(--color-background-tertiary, color-mix(in srgb, currentColor 6%, transparent));
}
.ask_user-option:focus-visible {
  outline: 2px solid var(--color-ring-primary, currentColor);
  outline-offset: 2px;
}
.ask_user-option__label { font-weight: var(--font-weight-semibold, 600); }
.ask_user-option__desc {
  color: var(--color-text-secondary, color-mix(in srgb, currentColor 70%, transparent));
  font-size: var(--font-text-sm-size, 0.8125rem);
  line-height: var(--font-text-sm-line-height, 1.4);
}
.ask_user__other { display: flex; gap: 8px; }
#ask_user-other {
  flex: 1 1 auto;
  min-width: 0;
  padding: 8px 10px;
  font: inherit;
  color: var(--color-text-primary, inherit);
  background: var(--color-background-primary, transparent);
  border: var(--border-width-regular, 1px) solid
    var(--color-border-primary, color-mix(in srgb, currentColor 24%, transparent));
  border-radius: 8px;
}
#ask_user-other::placeholder {
  color: var(--color-text-tertiary, color-mix(in srgb, currentColor 45%, transparent));
}
#ask_user-other:focus-visible {
  outline: 2px solid var(--color-ring-primary, currentColor);
  outline-offset: 1px;
}
#ask_user-other-submit {
  flex: 0 0 auto;
  padding: 8px 16px;
  font: inherit;
  font-weight: var(--font-weight-medium, 500);
  color: var(--color-text-inverse, var(--color-background-primary, #fff));
  background: var(--color-background-inverse, var(--color-text-primary, #111));
  border: none;
  border-radius: 8px;
  cursor: pointer;
}
#ask_user-other-submit:hover { opacity: 0.9; }
#ask_user-other-submit:focus-visible {
  outline: 2px solid var(--color-ring-primary, currentColor);
  outline-offset: 2px;
}
.ask_user__chosen {
  margin: 0;
  padding: 12px 14px;
  border: var(--border-width-regular, 1px) solid
    var(--color-border-primary, color-mix(in srgb, currentColor 14%, transparent));
  border-radius: 10px;
  background: var(--color-background-secondary, transparent);
}
.ask_user__chosen-label {
  color: var(--color-text-secondary, color-mix(in srgb, currentColor 70%, transparent));
  margin-right: 6px;
}
.ask_user__waiting {
  margin: 0;
  color: var(--color-text-secondary, color-mix(in srgb, currentColor 70%, transparent));
}`.trim();

export const TRANSCRIPT_VIEWER_APP_CSS = `
${APP_BASE_CSS}
#transcript { display: flex; flex-direction: column; gap: 12px; }
.transcript__header {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
  padding-bottom: 8px;
  border-bottom: var(--border-width-regular, 1px) solid
    var(--color-border-primary, color-mix(in srgb, currentColor 14%, transparent));
}
.transcript__title { font-weight: var(--font-weight-semibold, 600); }
.transcript__badge {
  text-transform: uppercase;
  font-size: var(--font-text-sm-size, 0.8125rem);
  letter-spacing: 0.04em;
  padding: 1px 6px;
  border-radius: 6px;
  border: var(--border-width-regular, 1px) solid
    var(--color-border-primary, color-mix(in srgb, currentColor 24%, transparent));
  color: var(--color-text-secondary, color-mix(in srgb, currentColor 70%, transparent));
}
.transcript__meta {
  color: var(--color-text-secondary, color-mix(in srgb, currentColor 70%, transparent));
  font-variant-numeric: tabular-nums;
}
.transcript__segments {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 420px;
  overflow-y: auto;
}
.seg {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 10px;
  align-items: start;
  padding: 4px 6px;
  border-radius: 8px;
}
.seg:hover {
  background: var(--color-background-tertiary, color-mix(in srgb, currentColor 6%, transparent));
}
.seg__ts {
  font: inherit;
  font-variant-numeric: tabular-nums;
  line-height: 1.6;
  padding: 0 6px;
  color: var(--color-text-secondary, color-mix(in srgb, currentColor 70%, transparent));
  background: transparent;
  border: var(--border-width-regular, 1px) solid
    var(--color-border-primary, color-mix(in srgb, currentColor 18%, transparent));
  border-radius: 6px;
  cursor: pointer;
}
.seg__ts:hover, .seg__ts[data-copied="true"] { color: var(--color-text-primary, inherit); }
.seg__ts:focus-visible {
  outline: 2px solid var(--color-ring-primary, currentColor);
  outline-offset: 1px;
}
.seg__text { line-height: 1.6; }
.transcript__empty {
  margin: 0;
  color: var(--color-text-secondary, color-mix(in srgb, currentColor 70%, transparent));
}`.trim();
