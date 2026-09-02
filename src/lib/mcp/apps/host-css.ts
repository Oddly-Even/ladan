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

/**
 * Shared chart styling (src/mcp-apps/shared/charts.ts SVG output), composed
 * into every app CSS block that renders charts. Series colors are set as
 * attributes by the chart module; this block only sizes the type and the
 * container.
 */
export const CHART_CSS = `
.chart { width: 100%; height: auto; display: block; }
.chart__title {
  font-size: var(--font-heading-sm-size, 1.0625rem);
  font-weight: var(--font-weight-semibold, 600);
}
.chart__tick, .chart__legend-label, .chart__pct {
  font-size: 11px;
  font-family: var(--font-sans, system-ui, sans-serif);
}
.chart__axis-label {
  font-size: var(--font-text-sm-size, 0.8125rem);
}
.tab-results__toggle { display: flex; gap: 0; width: fit-content; }
.tab-results__toggle-btn {
  padding: 4px 12px;
  font: inherit;
  font-size: var(--font-text-sm-size, 0.8125rem);
  color: var(--color-text-primary, inherit);
  background: transparent;
  border: var(--border-width-regular, 1px) solid
    var(--color-border-primary, color-mix(in srgb, currentColor 24%, transparent));
  cursor: pointer;
}
.tab-results__toggle-btn:first-child { border-radius: 8px 0 0 8px; }
.tab-results__toggle-btn:last-child { border-radius: 0 8px 8px 0; border-left: none; }
.tab-results__toggle-btn[aria-pressed="true"] {
  background: var(--color-background-tertiary, color-mix(in srgb, currentColor 8%, transparent));
  font-weight: var(--font-weight-medium, 500);
}
.tab-results__toggle-btn:focus-visible {
  outline: 2px solid var(--color-ring-primary, currentColor);
  outline-offset: -2px;
}
.tab-results__chart { width: 100%; }`.trim();

export const TABULAR_RESULTS_APP_CSS = `
${APP_BASE_CSS}
${CHART_CSS}
#tabular-results { display: flex; flex-direction: column; gap: 8px; }
.tab-results__scroll {
  overflow-x: auto;
  border: var(--border-width-regular, 1px) solid
    var(--color-border-primary, color-mix(in srgb, currentColor 14%, transparent));
  border-radius: 10px;
}
.tab-results__table {
  width: 100%;
  border-collapse: collapse;
  font-variant-numeric: tabular-nums;
  font-size: var(--font-text-sm-size, 0.8125rem);
  line-height: var(--font-text-sm-line-height, 1.4);
}
.tab-results__table th {
  position: sticky;
  top: 0;
  text-align: left;
  padding: 0;
  background: var(--color-background-secondary, transparent);
  border-bottom: var(--border-width-regular, 1px) solid
    var(--color-border-primary, color-mix(in srgb, currentColor 14%, transparent));
}
.tab-results__sort {
  display: block;
  width: 100%;
  padding: 8px 10px;
  font: inherit;
  font-weight: var(--font-weight-semibold, 600);
  text-align: inherit;
  color: var(--color-text-primary, inherit);
  background: transparent;
  border: none;
  cursor: pointer;
  white-space: nowrap;
}
.tab-results__sort:hover {
  background: var(--color-background-tertiary, color-mix(in srgb, currentColor 6%, transparent));
}
.tab-results__sort:focus-visible {
  outline: 2px solid var(--color-ring-primary, currentColor);
  outline-offset: -2px;
}
.tab-results__sort[data-dir]::after {
  content: attr(data-arrow);
  margin-left: 4px;
  color: var(--color-text-secondary, color-mix(in srgb, currentColor 70%, transparent));
}
.tab-results__table td {
  padding: 6px 10px;
  border-bottom: var(--border-width-regular, 1px) solid
    var(--color-border-primary, color-mix(in srgb, currentColor 8%, transparent));
  white-space: nowrap;
  max-width: 320px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.tab-results__table tbody tr:last-child td { border-bottom: none; }
.tab-results__table tbody tr:hover td {
  background: var(--color-background-tertiary, color-mix(in srgb, currentColor 4%, transparent));
}
.tab-results__table td[data-num] { text-align: right; }
.tab-results__table td[data-null] {
  color: var(--color-text-tertiary, color-mix(in srgb, currentColor 45%, transparent));
  font-style: italic;
}
.tab-results__footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.tab-results__count {
  color: var(--color-text-secondary, color-mix(in srgb, currentColor 70%, transparent));
  font-size: var(--font-text-sm-size, 0.8125rem);
}
.tab-results__pager { display: flex; align-items: center; gap: 8px; }
.tab-results__page-btn {
  padding: 4px 10px;
  font: inherit;
  font-size: var(--font-text-sm-size, 0.8125rem);
  color: var(--color-text-primary, inherit);
  background: transparent;
  border: var(--border-width-regular, 1px) solid
    var(--color-border-primary, color-mix(in srgb, currentColor 24%, transparent));
  border-radius: 8px;
  cursor: pointer;
}
.tab-results__page-btn:hover:not(:disabled) {
  background: var(--color-background-tertiary, color-mix(in srgb, currentColor 6%, transparent));
}
.tab-results__page-btn:disabled { opacity: 0.4; cursor: default; }
.tab-results__page-btn:focus-visible {
  outline: 2px solid var(--color-ring-primary, currentColor);
  outline-offset: 2px;
}
.tab-results__banner {
  margin: 0;
  padding: 8px 12px;
  border: var(--border-width-regular, 1px) solid
    var(--color-border-primary, color-mix(in srgb, currentColor 18%, transparent));
  border-radius: 8px;
  background: var(--color-background-secondary, transparent);
  color: var(--color-text-secondary, color-mix(in srgb, currentColor 70%, transparent));
  font-size: var(--font-text-sm-size, 0.8125rem);
}
.tab-results__plan {
  margin: 0;
  padding: 12px;
  overflow-x: auto;
  border: var(--border-width-regular, 1px) solid
    var(--color-border-primary, color-mix(in srgb, currentColor 14%, transparent));
  border-radius: 10px;
  background: var(--color-background-secondary, transparent);
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: var(--font-text-sm-size, 0.8125rem);
  line-height: 1.5;
  white-space: pre;
}
.tab-results__waiting, .tab-results__empty {
  margin: 0;
  color: var(--color-text-secondary, color-mix(in srgb, currentColor 70%, transparent));
}
.tab-results__meta {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
}
.tab-results__title { font-weight: var(--font-weight-semibold, 600); }
.tab-results__badge {
  text-transform: uppercase;
  font-size: var(--font-text-sm-size, 0.8125rem);
  letter-spacing: 0.04em;
  padding: 1px 6px;
  border-radius: 6px;
  border: var(--border-width-regular, 1px) solid
    var(--color-border-primary, color-mix(in srgb, currentColor 24%, transparent));
  color: var(--color-text-secondary, color-mix(in srgb, currentColor 70%, transparent));
}
.tab-results__th {
  display: block;
  padding: 8px 10px;
  font-weight: var(--font-weight-semibold, 600);
  white-space: nowrap;
}
.tab-results__section-title {
  margin: 4px 0 0;
  font-weight: var(--font-weight-semibold, 600);
  font-size: var(--font-text-sm-size, 0.8125rem);
}
.tab-results__profile { white-space: normal; }
.tab-results__chip {
  display: inline-block;
  margin: 1px 3px 1px 0;
  padding: 0 6px;
  border-radius: 6px;
  border: var(--border-width-regular, 1px) solid
    var(--color-border-primary, color-mix(in srgb, currentColor 18%, transparent));
  font-size: var(--font-text-sm-size, 0.8125rem);
}
.tab-results__muted {
  color: var(--color-text-tertiary, color-mix(in srgb, currentColor 45%, transparent));
  font-size: var(--font-text-sm-size, 0.8125rem);
}
.tab-results__checks {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.tab-results__check {
  display: flex;
  gap: 8px;
  align-items: baseline;
  padding: 6px 10px;
  border: var(--border-width-regular, 1px) solid
    var(--color-border-primary, color-mix(in srgb, currentColor 14%, transparent));
  border-radius: 8px;
}
.tab-results__check-mark { font-weight: var(--font-weight-semibold, 600); }
.tab-results__check[data-passed="false"] .tab-results__check-mark { color: hsl(355 65% 54%); }
.tab-results__check[data-passed="true"] .tab-results__check-mark { color: hsl(145 55% 40%); }`.trim();

/** Shared waiting/empty line used by the render-only result apps. */
const APP_WAITING_CSS = `
.app__waiting {
  margin: 0;
  color: var(--color-text-secondary, color-mix(in srgb, currentColor 70%, transparent));
}`.trim();

export const SCOPE_CARD_APP_CSS = `
${APP_BASE_CSS}
${APP_WAITING_CSS}
#scope-card { display: flex; flex-direction: column; gap: 8px; }
.scope__card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px 14px;
  border: var(--border-width-regular, 1px) solid
    var(--color-border-primary, color-mix(in srgb, currentColor 14%, transparent));
  border-radius: 10px;
  background: var(--color-background-secondary, transparent);
}
.scope__name { margin: 0; font-weight: var(--font-weight-semibold, 600); }
.scope__desc, .scope__counts {
  margin: 0;
  color: var(--color-text-secondary, color-mix(in srgb, currentColor 70%, transparent));
  font-size: var(--font-text-sm-size, 0.8125rem);
  line-height: var(--font-text-sm-line-height, 1.4);
}
.scope__subtitle {
  margin: 4px 0 0;
  font-size: var(--font-text-sm-size, 0.8125rem);
  font-weight: var(--font-weight-semibold, 600);
}
.scope__questions {
  margin: 0;
  padding-left: 18px;
  font-size: var(--font-text-sm-size, 0.8125rem);
  line-height: var(--font-text-sm-line-height, 1.5);
}
.scope__chips { margin: 0; display: flex; gap: 4px; flex-wrap: wrap; }
.scope__chip {
  padding: 0 6px;
  border-radius: 6px;
  border: var(--border-width-regular, 1px) solid
    var(--color-border-primary, color-mix(in srgb, currentColor 18%, transparent));
  font-size: var(--font-text-sm-size, 0.8125rem);
}`.trim();

export const LINEAGE_GRAPH_APP_CSS = `
${APP_BASE_CSS}
${APP_WAITING_CSS}
#lineage { display: flex; flex-direction: column; }
.lineage__chain {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}
.lineage__level {
  position: relative;
  padding: 10px 12px 10px 26px;
  border: var(--border-width-regular, 1px) solid
    var(--color-border-primary, color-mix(in srgb, currentColor 14%, transparent));
  border-radius: 10px;
  background: var(--color-background-secondary, transparent);
  margin-bottom: 14px;
}
.lineage__level::before {
  content: "";
  position: absolute;
  left: 12px;
  top: 14px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: currentColor;
  opacity: 0.55;
}
.lineage__level:not(:last-child)::after {
  content: "";
  position: absolute;
  left: 15px;
  bottom: -15px;
  width: 1px;
  height: 14px;
  background: var(--color-border-primary, color-mix(in srgb, currentColor 24%, transparent));
}
.lineage__label {
  margin: 0 0 2px;
  font-weight: var(--font-weight-semibold, 600);
  font-size: var(--font-text-sm-size, 0.8125rem);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--color-text-secondary, color-mix(in srgb, currentColor 70%, transparent));
}
.lineage__field { display: flex; gap: 8px; font-size: var(--font-text-sm-size, 0.8125rem); }
.lineage__key {
  flex: 0 0 90px;
  color: var(--color-text-tertiary, color-mix(in srgb, currentColor 45%, transparent));
}
.lineage__value { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lineage__pages {
  margin: 4px 0 0;
  font-size: var(--font-text-sm-size, 0.8125rem);
  color: var(--color-text-secondary, color-mix(in srgb, currentColor 70%, transparent));
}`.trim();

export const CITATIONS_PANEL_APP_CSS = `
${APP_BASE_CSS}
${APP_WAITING_CSS}
#citations { display: flex; flex-direction: column; gap: 8px; }
.cit__header { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.cit__count, .cit__grounded {
  color: var(--color-text-secondary, color-mix(in srgb, currentColor 70%, transparent));
  font-size: var(--font-text-sm-size, 0.8125rem);
}
.cit__list { display: flex; flex-direction: column; gap: 6px; }
.cit__card {
  display: flex;
  gap: 10px;
  align-items: baseline;
  width: 100%;
  text-align: left;
  padding: 10px 12px;
  font: inherit;
  color: var(--color-text-primary, inherit);
  background: var(--color-background-secondary, transparent);
  border: var(--border-width-regular, 1px) solid
    var(--color-border-primary, color-mix(in srgb, currentColor 14%, transparent));
  border-radius: 10px;
  cursor: pointer;
}
.cit__card:disabled { cursor: default; }
.cit__card:hover:not(:disabled) {
  background: var(--color-background-tertiary, color-mix(in srgb, currentColor 6%, transparent));
}
.cit__card:focus-visible {
  outline: 2px solid var(--color-ring-primary, currentColor);
  outline-offset: 2px;
}
.cit__n {
  font-variant-numeric: tabular-nums;
  color: var(--color-text-secondary, color-mix(in srgb, currentColor 70%, transparent));
}
.cit__body { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.cit__title { font-weight: var(--font-weight-semibold, 600); }
.cit__meta {
  color: var(--color-text-secondary, color-mix(in srgb, currentColor 70%, transparent));
  font-size: var(--font-text-sm-size, 0.8125rem);
}`.trim();

export const DATAPORTAL_BROWSER_APP_CSS = `
${APP_BASE_CSS}
#dataportal { display: flex; flex-direction: column; gap: 10px; }
.dp__header { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.dp__count {
  color: var(--color-text-secondary, color-mix(in srgb, currentColor 70%, transparent));
  font-size: var(--font-text-sm-size, 0.8125rem);
}
.dp__clear {
  padding: 2px 10px;
  font: inherit;
  font-size: var(--font-text-sm-size, 0.8125rem);
  color: var(--color-text-primary, inherit);
  background: transparent;
  border: var(--border-width-regular, 1px) solid
    var(--color-border-primary, color-mix(in srgb, currentColor 24%, transparent));
  border-radius: 8px;
  cursor: pointer;
}
.dp__layout { display: grid; gap: 12px; grid-template-columns: minmax(160px, 220px) 1fr; }
@media (max-width: 560px) { .dp__layout { grid-template-columns: 1fr; } }
.dp__sidebar { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.dp__facets-title, .dp__facet-title {
  margin: 0;
  font-size: var(--font-text-sm-size, 0.8125rem);
  font-weight: var(--font-weight-semibold, 600);
}
.dp__facet { display: flex; flex-direction: column; gap: 2px; }
.dp__facet-value {
  display: flex;
  justify-content: space-between;
  gap: 6px;
  width: 100%;
  padding: 3px 8px;
  font: inherit;
  font-size: var(--font-text-sm-size, 0.8125rem);
  text-align: left;
  color: var(--color-text-primary, inherit);
  background: transparent;
  border: none;
  border-radius: 6px;
  cursor: pointer;
}
.dp__facet-value:hover {
  background: var(--color-background-tertiary, color-mix(in srgb, currentColor 6%, transparent));
}
.dp__facet-value[aria-pressed="true"] {
  background: var(--color-background-tertiary, color-mix(in srgb, currentColor 10%, transparent));
  font-weight: var(--font-weight-medium, 500);
}
.dp__facet-value:focus-visible {
  outline: 2px solid var(--color-ring-primary, currentColor);
  outline-offset: -2px;
}
.dp__facet-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dp__facet-count {
  color: var(--color-text-tertiary, color-mix(in srgb, currentColor 45%, transparent));
  font-variant-numeric: tabular-nums;
}
.dp__results { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.dp__card {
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
.dp__card:hover {
  background: var(--color-background-tertiary, color-mix(in srgb, currentColor 6%, transparent));
}
.dp__card:focus-visible {
  outline: 2px solid var(--color-ring-primary, currentColor);
  outline-offset: 2px;
}
.dp__title { font-weight: var(--font-weight-semibold, 600); }
.dp__publisher {
  color: var(--color-text-secondary, color-mix(in srgb, currentColor 70%, transparent));
  font-size: var(--font-text-sm-size, 0.8125rem);
}
.dp__desc {
  color: var(--color-text-secondary, color-mix(in srgb, currentColor 70%, transparent));
  font-size: var(--font-text-sm-size, 0.8125rem);
  line-height: var(--font-text-sm-line-height, 1.4);
}
.dp__badges { display: flex; gap: 4px; flex-wrap: wrap; }
.dp__badge {
  font-size: var(--font-text-sm-size, 0.8125rem);
  padding: 0 6px;
  border-radius: 6px;
  border: var(--border-width-regular, 1px) solid
    var(--color-border-primary, color-mix(in srgb, currentColor 18%, transparent));
  color: var(--color-text-secondary, color-mix(in srgb, currentColor 70%, transparent));
}
.dp__pager { display: flex; align-items: center; gap: 8px; justify-content: flex-end; }
.dp__page-btn {
  padding: 4px 10px;
  font: inherit;
  font-size: var(--font-text-sm-size, 0.8125rem);
  color: var(--color-text-primary, inherit);
  background: transparent;
  border: var(--border-width-regular, 1px) solid
    var(--color-border-primary, color-mix(in srgb, currentColor 24%, transparent));
  border-radius: 8px;
  cursor: pointer;
}
.dp__page-btn:disabled { opacity: 0.4; cursor: default; }
.dp__waiting, .dp__empty, .dp__loading {
  margin: 0;
  color: var(--color-text-secondary, color-mix(in srgb, currentColor 70%, transparent));
}
.dp__error { margin: 0; color: hsl(355 65% 54%); }`.trim();

export const CHART_APP_CSS = `
${APP_BASE_CSS}
${CHART_CSS}
#chart { display: flex; flex-direction: column; }
.chart-app__waiting {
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
