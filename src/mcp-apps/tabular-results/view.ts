/**
 * Pure DOM glue for the tabular-results MCP App view — free of the
 * `@modelcontextprotocol/ext-apps` SDK and browser globals at module load so it
 * can be unit-tested in jsdom. `entry.ts` wires a real `App` to it.
 *
 * Renders the tabular tools' `structuredContent` (discriminated by `view`):
 *   - `"query"` — a sortable, client-side-paginated grid over the row-capped
 *     result set (the full set is present losslessly; no server roundtrip), a
 *     truncation banner when the SQL produced more rows than the cap, and a
 *     coverage banner when unparseable CSV lines were skipped. An `explain`
 *     payload renders as the plan text instead.
 * Later views (`"inspect"`, `"checks"`) extend the same discriminator.
 */

import { renderChart } from "../shared/charts";

export const PAGE_SIZE = 50;

type Cell = unknown;

type QueryContent = {
  view: "query";
  columns?: string[];
  rows?: Cell[][];
  returned_rows?: number;
  truncated?: boolean;
  row_limit?: number;
  explain?: string;
  parsed_rows?: number;
  rejected_rows?: number;
};

type ColumnProfile = { distinctCount?: number; values?: string[]; min?: string; max?: string };

type InspectContent = {
  view: "inspect";
  name?: string;
  kind?: string;
  sheet?: {
    name?: string;
    columns?: Array<{ name?: string; type?: string; profile?: ColumnProfile }>;
    row_count?: number;
    rejected_rows?: number;
    sample_rows?: Array<Record<string, unknown>>;
  };
  available_sheets?: string[];
  query_alias?: string;
};

type ChecksContent = {
  view: "checks";
  checks?: Array<{ name?: string; passed?: boolean; value?: unknown }>;
  passed?: number;
  failed?: number;
  all_passed?: boolean;
};

type TabularContent = QueryContent | InspectContent | ChecksContent;

type StructuredContent = TabularContent | { view?: undefined };

/** Minimal app-bridge surface this view needs. Mirrors ask-user/view. */
export type TabularResultsHost = {
  ontoolresult?: (params: { structuredContent?: unknown }) => void;
  getDisplayData?: () => { structuredContent?: unknown } | undefined;
  /** Host context (theme, locale, …) captured during the handshake. */
  getHostContext?: () => { locale?: string } | undefined;
};

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Chrome strings adapt to the host locale (BCP-47). Mirrors ask-user. */
function chrome(locale: string | undefined) {
  const sv = locale?.toLowerCase().startsWith("sv");
  return {
    waiting: sv ? "Inväntar resultat…" : "Waiting for a result…",
    empty: sv ? "Inga rader." : "No rows.",
    rows: (n: number) => (sv ? `${n} rader` : `${n} rows`),
    oneRow: sv ? "1 rad" : "1 row",
    pageOf: (page: number, pages: number) =>
      sv ? `Sida ${page} av ${pages}` : `Page ${page} of ${pages}`,
    prev: sv ? "Föregående" : "Previous",
    next: sv ? "Nästa" : "Next",
    truncated: (limit: number) =>
      sv
        ? `Visar de första ${limit} raderna — förfina SQL-frågan för att se fler.`
        : `Showing the first ${limit} rows — refine the SQL to see more.`,
    rejected: (n: number) =>
      sv
        ? `${n} rader kunde inte tolkas och ingår inte i resultatet.`
        : `${n} rows could not be parsed and are excluded from the result.`,
    sortHint: sv ? "Sortera" : "Sort",
    tableMode: sv ? "Tabell" : "Table",
    chartMode: sv ? "Diagram" : "Chart",
    columnHeader: sv ? "Kolumn" : "Column",
    typeHeader: sv ? "Typ" : "Type",
    valuesHeader: sv ? "Värden" : "Values",
    rowCount: (n: number) => (sv ? `${n} rader` : `${n} rows`),
    sampleTitle: sv ? "Exempelrader" : "Sample rows",
    distinct: (n: number) => (sv ? `${n} unika` : `${n} distinct`),
    checksSummary: (passed: number, total: number) =>
      sv ? `${passed} av ${total} kontroller godkända` : `${passed} of ${total} checks passed`,
    checkValue: sv ? "värde" : "value",
  };
}

/** How a chartable result maps onto a chart: label column + numeric series. */
type Chartable = {
  labelCol: number;
  valueCols: number[];
  chartType: "bar" | "line";
};

/** Cap above which a category chart stops being readable. */
const CHART_MAX_ROWS = 100;

/**
 * A result is chartable when it has 1..100 rows, at least one numeric column,
 * and a single label column: the one non-numeric column, or (all-numeric
 * results, e.g. `year, value`) the first column. Sequential/numeric labels
 * render as a line, categories as bars.
 */
export function chartability(rows: Cell[][], numeric: boolean[]): Chartable | null {
  if (rows.length === 0 || rows.length > CHART_MAX_ROWS) return null;
  if (numeric.length < 2) return null;
  const nonNumeric = numeric.map((n, i) => (n ? null : i)).filter((i): i is number => i !== null);
  let labelCol: number;
  if (nonNumeric.length === 0) {
    labelCol = 0;
  } else if (nonNumeric.length === 1) {
    labelCol = nonNumeric[0]!;
  } else {
    return null;
  }
  const valueCols = numeric
    .map((n, i) => (n && i !== labelCol ? i : null))
    .filter((i): i is number => i !== null);
  if (valueCols.length === 0) return null;
  return { labelCol, valueCols, chartType: numeric[labelCol] ? "line" : "bar" };
}

type Chrome = ReturnType<typeof chrome>;

function parse(structuredContent: unknown): TabularContent | undefined {
  const sc = structuredContent as StructuredContent | undefined;
  if (!sc || typeof sc !== "object") return undefined;
  if (sc.view !== "query" && sc.view !== "inspect" && sc.view !== "checks") return undefined;
  return sc;
}

/**
 * Numeric reading of a cell, or null. DuckDB rows arrive via `getRowsJson()`,
 * which serializes BIGINT (the common integer type) as a STRING — so numeric
 * strings count as numbers for alignment and sorting.
 */
function numericValue(v: Cell): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
}

/** True when every non-null cell in the column reads as a finite number. */
function isNumericColumn(rows: Cell[][], col: number): boolean {
  let seen = false;
  for (const row of rows) {
    const v = row[col];
    if (v === null || v === undefined) continue;
    if (numericValue(v) === null) return false;
    seen = true;
  }
  return seen;
}

/** Non-null cell compare; null placement is handled by the sort wrapper. */
function compareCells(a: Cell, b: Cell): number {
  const na = numericValue(a);
  const nb = numericValue(b);
  if (na !== null && nb !== null) return na - nb;
  return String(a).localeCompare(String(b), undefined, { numeric: true });
}

export function attachTabularResultsApp(host: TabularResultsHost, doc: Document): void {
  const localeOf = () => host.getHostContext?.()?.locale;

  let current: TabularContent | undefined;
  let sortCol: number | null = null;
  let sortDir: 1 | -1 = 1;
  let page = 0;
  let mode: "table" | "chart" = "table";

  const renderInspect = (root: HTMLElement, sc: InspectContent, c: Chrome): void => {
    const sheet = sc.sheet ?? {};
    const columns = sheet.columns ?? [];
    const sampleRows = sheet.sample_rows ?? [];
    const columnNames = columns.map((col) => col.name ?? "");

    const profileCell = (profile: ColumnProfile | undefined): string => {
      if (!profile) return "";
      const parts: string[] = [];
      if (profile.values?.length) {
        parts.push(
          profile.values
            .map((v) => `<span class="tab-results__chip">${escapeHtml(v)}</span>`)
            .join(""),
        );
      } else if (profile.min !== undefined && profile.max !== undefined) {
        parts.push(
          `<span class="tab-results__chip">${escapeHtml(profile.min)} – ${escapeHtml(profile.max)}</span>`,
        );
      }
      if (profile.distinctCount !== undefined) {
        parts.push(
          `<span class="tab-results__muted">${escapeHtml(c.distinct(profile.distinctCount))}</span>`,
        );
      }
      return parts.join(" ");
    };

    const schemaRows = columns
      .map(
        (col) => `<tr>
          <td title="${escapeHtml(col.name ?? "")}">${escapeHtml(col.name ?? "")}</td>
          <td><code>${escapeHtml(col.type ?? "")}</code></td>
          <td class="tab-results__profile">${profileCell(col.profile)}</td>
        </tr>`,
      )
      .join("");

    const sample =
      sampleRows.length > 0
        ? `<p class="tab-results__section-title">${escapeHtml(c.sampleTitle)}</p>
          <div class="tab-results__scroll">
            <table class="tab-results__table">
              <thead><tr>${columnNames.map((n) => `<th scope="col"><span class="tab-results__th">${escapeHtml(n)}</span></th>`).join("")}</tr></thead>
              <tbody>${sampleRows
                .map(
                  (row) =>
                    `<tr>${columnNames
                      .map((n) => {
                        const v = row[n];
                        if (v === null || v === undefined) return `<td data-null>–</td>`;
                        const text = escapeHtml(String(v));
                        return `<td title="${text}">${text}</td>`;
                      })
                      .join("")}</tr>`,
                )
                .join("")}</tbody>
            </table>
          </div>`
        : "";

    root.innerHTML = `
      <div class="tab-results__meta">
        <span class="tab-results__title">${escapeHtml(sc.name ?? "")}</span>
        ${sc.kind ? `<span class="tab-results__badge">${escapeHtml(sc.kind)}</span>` : ""}
        ${sheet.row_count !== undefined ? `<span class="tab-results__count">${escapeHtml(c.rowCount(sheet.row_count))}</span>` : ""}
      </div>
      ${(sheet.rejected_rows ?? 0) > 0 ? `<p class="tab-results__banner">${escapeHtml(c.rejected(sheet.rejected_rows!))}</p>` : ""}
      <div class="tab-results__scroll">
        <table class="tab-results__table">
          <thead><tr>
            <th scope="col"><span class="tab-results__th">${escapeHtml(c.columnHeader)}</span></th>
            <th scope="col"><span class="tab-results__th">${escapeHtml(c.typeHeader)}</span></th>
            <th scope="col"><span class="tab-results__th">${escapeHtml(c.valuesHeader)}</span></th>
          </tr></thead>
          <tbody>${schemaRows}</tbody>
        </table>
      </div>
      ${sample}`;
  };

  const renderChecks = (root: HTMLElement, sc: ChecksContent, c: Chrome): void => {
    const checks = sc.checks ?? [];
    const passed = sc.passed ?? checks.filter((ch) => ch.passed).length;
    const items = checks
      .map((check) => {
        const ok = check.passed === true;
        const value =
          !ok && check.value !== undefined && check.value !== null
            ? `<span class="tab-results__muted">(${escapeHtml(c.checkValue)}: ${escapeHtml(String(check.value))})</span>`
            : "";
        return `<li class="tab-results__check" data-passed="${ok}">
          <span class="tab-results__check-mark" aria-hidden="true">${ok ? "✓" : "✗"}</span>
          <span>${escapeHtml(check.name ?? "")} ${value}</span>
        </li>`;
      })
      .join("");
    root.innerHTML = `
      <p class="tab-results__section-title" data-all-passed="${sc.all_passed === true}">${escapeHtml(
        c.checksSummary(passed, checks.length),
      )}</p>
      <ul class="tab-results__checks">${items}</ul>`;
  };

  const render = (): void => {
    const root = doc.getElementById("tabular-results");
    if (!root) return;
    const c = chrome(localeOf());

    if (!current) {
      root.innerHTML = `<p class="tab-results__waiting">${escapeHtml(c.waiting)}</p>`;
      return;
    }

    if (current.view === "inspect") {
      renderInspect(root, current, c);
      return;
    }
    if (current.view === "checks") {
      renderChecks(root, current, c);
      return;
    }

    if (current.explain !== undefined) {
      root.innerHTML = `<pre class="tab-results__plan">${escapeHtml(current.explain)}</pre>`;
      return;
    }

    const columns = current.columns ?? [];
    const rows = current.rows ?? [];

    const banners: string[] = [];
    if (current.truncated && current.row_limit !== undefined) {
      banners.push(
        `<p class="tab-results__banner">${escapeHtml(c.truncated(current.row_limit))}</p>`,
      );
    }
    const rejected = current.rejected_rows ?? 0;
    if (rejected > 0) {
      banners.push(`<p class="tab-results__banner">${escapeHtml(c.rejected(rejected))}</p>`);
    }

    if (columns.length === 0 || rows.length === 0) {
      root.innerHTML = `${banners.join("")}<p class="tab-results__empty">${escapeHtml(c.empty)}</p>`;
      return;
    }

    const col = sortCol;
    const sorted =
      col === null
        ? rows
        : [...rows].sort((a, b) => {
            const av = a[col];
            const bv = b[col];
            const aNull = av === null || av === undefined;
            const bNull = bv === null || bv === undefined;
            // Nulls sort last regardless of direction.
            if (aNull || bNull) return aNull && bNull ? 0 : aNull ? 1 : -1;
            return sortDir * compareCells(av, bv);
          });

    const pages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
    if (page >= pages) page = pages - 1;
    const pageRows = sorted.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

    const numeric = columns.map((_, i) => isNumericColumn(rows, i));
    const asChart = chartability(rows, numeric);

    const toggle = asChart
      ? `<div class="tab-results__toggle" role="group">
          <button type="button" class="tab-results__toggle-btn" id="tab-results-mode-table" ${mode === "table" ? 'aria-pressed="true"' : 'aria-pressed="false"'}>${escapeHtml(c.tableMode)}</button>
          <button type="button" class="tab-results__toggle-btn" id="tab-results-mode-chart" ${mode === "chart" ? 'aria-pressed="true"' : 'aria-pressed="false"'}>${escapeHtml(c.chartMode)}</button>
        </div>`
      : "";
    const wireToggle = (): void => {
      doc.getElementById("tab-results-mode-table")?.addEventListener("click", () => {
        mode = "table";
        render();
      });
      doc.getElementById("tab-results-mode-chart")?.addEventListener("click", () => {
        mode = "chart";
        render();
      });
    };

    if (asChart && mode === "chart") {
      root.innerHTML = `
        ${banners.join("")}
        ${toggle}
        <div class="tab-results__chart" id="tab-results-chart"></div>`;
      const spec = {
        type: asChart.chartType,
        labels: rows.map((r) => String(r[asChart.labelCol] ?? "")),
        series: asChart.valueCols.map((ci) => ({
          name: columns[ci],
          values: rows.map((r) => numericValue(r[ci])),
        })),
        xLabel: columns[asChart.labelCol],
      } as const;
      doc
        .getElementById("tab-results-chart")
        ?.appendChild(renderChart(doc, spec, { locale: localeOf() ?? "en" }));
      wireToggle();
      return;
    }

    const header = columns
      .map((name, i) => {
        const active = sortCol === i;
        const dirAttrs = active
          ? ` data-dir="${sortDir === 1 ? "asc" : "desc"}" data-arrow="${sortDir === 1 ? "↑" : "↓"}" aria-sort="${sortDir === 1 ? "ascending" : "descending"}"`
          : "";
        return `<th scope="col"><button type="button" class="tab-results__sort" data-col="${i}" title="${escapeHtml(c.sortHint)}"${dirAttrs}>${escapeHtml(name)}</button></th>`;
      })
      .join("");

    const body = pageRows
      .map(
        (row) =>
          `<tr>${row
            .map((cell, i) => {
              if (cell === null || cell === undefined) return `<td data-null>–</td>`;
              const text = escapeHtml(String(cell));
              return numeric[i]
                ? `<td data-num title="${text}">${text}</td>`
                : `<td title="${text}">${text}</td>`;
            })
            .join("")}</tr>`,
      )
      .join("");

    const count = rows.length === 1 ? c.oneRow : c.rows(rows.length);
    const pager =
      pages > 1
        ? `<div class="tab-results__pager">
            <button type="button" class="tab-results__page-btn" id="tab-results-prev" ${page === 0 ? "disabled" : ""}>${escapeHtml(c.prev)}</button>
            <span class="tab-results__count">${escapeHtml(c.pageOf(page + 1, pages))}</span>
            <button type="button" class="tab-results__page-btn" id="tab-results-next" ${page >= pages - 1 ? "disabled" : ""}>${escapeHtml(c.next)}</button>
          </div>`
        : "";

    root.innerHTML = `
      ${banners.join("")}
      ${toggle}
      <div class="tab-results__scroll">
        <table class="tab-results__table">
          <thead><tr>${header}</tr></thead>
          <tbody>${body}</tbody>
        </table>
      </div>
      <div class="tab-results__footer">
        <span class="tab-results__count">${escapeHtml(count)}</span>
        ${pager}
      </div>`;

    wireToggle();
    root.querySelectorAll<HTMLButtonElement>(".tab-results__sort").forEach((btn) => {
      btn.addEventListener("click", () => {
        const col = Number(btn.dataset.col);
        if (sortCol === col) {
          sortDir = sortDir === 1 ? -1 : 1;
        } else {
          sortCol = col;
          sortDir = 1;
        }
        page = 0;
        render();
      });
    });
    doc.getElementById("tab-results-prev")?.addEventListener("click", () => {
      if (page > 0) {
        page -= 1;
        render();
      }
    });
    doc.getElementById("tab-results-next")?.addEventListener("click", () => {
      page += 1;
      render();
    });
  };

  const accept = (structuredContent: unknown): void => {
    const sc = parse(structuredContent);
    if (!sc) return;
    current = sc;
    sortCol = null;
    sortDir = 1;
    page = 0;
    mode = "table";
    render();
  };

  host.ontoolresult = (params) => accept(params.structuredContent);
  // Initial render from any already-present display data (host replay).
  const replay = host.getDisplayData?.()?.structuredContent;
  if (replay !== undefined) accept(replay);
  render();
}
