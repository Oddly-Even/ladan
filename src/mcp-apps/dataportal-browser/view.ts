/**
 * Pure DOM glue for the dataportal-browser MCP App view — free of the
 * `@modelcontextprotocol/ext-apps` SDK and browser globals at module load so it
 * can be unit-tested in jsdom. `entry.ts` wires a real `App` to it.
 *
 * Renders `search_dataportal`'s `structuredContent` as result cards with a
 * facet sidebar and pagination. Unlike the tabular grid, the data lives
 * upstream at dataportal.se — facet clicks and page turns RE-INVOKE the tool
 * via `callServerTool`, targeting the live wire name stamped into
 * `structuredContent.tool_name` and reproducing the applied filters from
 * `structuredContent.applied` (the ask_user pattern).
 */

export const SEARCH_DATAPORTAL_TOOL_NAME = "search_dataportal";

/** facets key → the plural filter input that accepts its values. */
const FACET_FILTER_INPUT: Record<string, string> = {
  publisher: "publishers",
  publisher_type: "publisher_types",
  theme: "themes",
  format: "formats",
  license: "licenses",
  frequency: "frequencies",
  hvd_category: "hvd_categories",
  access_rights: "access_rights",
};

type FacetValue = { value: string; label?: string; count: number };
type Facets = Record<string, { values?: FacetValue[]; total_values?: number }>;

type Hit = {
  title?: string;
  description?: string | null;
  publisher?: string | null;
  modified?: string | null;
  formats?: string[];
  resource_types?: string[];
  dataportal_url?: string;
};

type Payload = {
  tool_name?: string;
  total?: number;
  offset?: number;
  limit?: number;
  has_more?: boolean;
  results?: Hit[];
  facets?: Facets;
  applied?: Record<string, unknown>;
};

/** Minimal app-bridge surface this view needs. */
export type DataportalBrowserHost = {
  ontoolresult?: (params: { structuredContent?: unknown }) => void;
  getDisplayData?: () => { structuredContent?: unknown } | undefined;
  getHostContext?: () => { locale?: string } | undefined;
  callServerTool: (params: {
    name: string;
    arguments?: Record<string, unknown>;
  }) => Promise<{ structuredContent?: unknown }>;
  openLink?: (params: { url: string }) => void | Promise<unknown>;
};

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function chrome(locale: string | undefined) {
  const sv = locale?.toLowerCase().startsWith("sv");
  return {
    waiting: sv ? "Inväntar sökresultat…" : "Waiting for search results…",
    hits: (n: number) => (sv ? `${n} träffar` : `${n} hits`),
    empty: sv ? "Inga träffar." : "No hits.",
    prev: sv ? "Föregående" : "Previous",
    next: sv ? "Nästa" : "Next",
    pageOf: (from: number, to: number, total: number) =>
      sv ? `${from}–${to} av ${total}` : `${from}–${to} of ${total}`,
    filters: sv ? "Filter" : "Filters",
    clear: sv ? "Rensa filter" : "Clear filters",
    loading: sv ? "Hämtar…" : "Loading…",
    error: sv ? "Sökningen misslyckades — försök igen." : "The search failed — try again.",
    facetTitle: (key: string): string => {
      const titles: Record<string, [string, string]> = {
        publisher: ["Utgivare", "Publisher"],
        publisher_type: ["Utgivartyp", "Publisher type"],
        theme: ["Tema", "Theme"],
        format: ["Format", "Format"],
        license: ["Licens", "License"],
        frequency: ["Uppdateringsfrekvens", "Update frequency"],
        hvd_category: ["HVD-kategori", "HVD category"],
        access_rights: ["Åtkomst", "Access"],
      };
      const pair = titles[key];
      return pair ? (sv ? pair[0] : pair[1]) : key;
    },
  };
}

function parse(structuredContent: unknown): Payload | undefined {
  const sc = structuredContent as Payload | undefined;
  if (!sc || typeof sc !== "object" || !Array.isArray(sc.results)) return undefined;
  return sc;
}

export function attachDataportalBrowserApp(host: DataportalBrowserHost, doc: Document): void {
  const localeOf = () => host.getHostContext?.()?.locale;

  let current: Payload | undefined;
  let busy = false;
  let failed = false;

  const reinvoke = (args: Record<string, unknown>): void => {
    if (busy) return;
    busy = true;
    failed = false;
    render();
    void host
      .callServerTool({
        name: current?.tool_name ?? SEARCH_DATAPORTAL_TOOL_NAME,
        arguments: { include_facets: true, ...args },
      })
      .then((result) => {
        const sc = parse(result.structuredContent);
        if (sc) current = sc;
        else failed = true;
      })
      .catch(() => {
        failed = true;
      })
      .finally(() => {
        busy = false;
        render();
      });
  };

  /** The applied filters, cloned for mutation on a facet click. */
  const appliedNow = (): Record<string, unknown> => ({ ...(current?.applied ?? {}) });

  const toggleFacet = (facetKey: string, value: string): void => {
    const input = FACET_FILTER_INPUT[facetKey];
    if (!input) return;
    const applied = appliedNow();
    const existing = Array.isArray(applied[input])
      ? ([...(applied[input] as unknown[])] as string[])
      : [];
    const idx = existing.indexOf(value);
    if (idx === -1) existing.push(value);
    else existing.splice(idx, 1);
    if (existing.length > 0) applied[input] = existing;
    else delete applied[input];
    reinvoke({ ...applied, offset: 0, ...(current?.limit ? { limit: current.limit } : {}) });
  };

  const isActive = (facetKey: string, value: string): boolean => {
    const input = FACET_FILTER_INPUT[facetKey];
    const arr = current?.applied?.[input ?? ""];
    return Array.isArray(arr) && (arr as unknown[]).includes(value);
  };

  const render = (): void => {
    const root = doc.getElementById("dataportal");
    if (!root) return;
    const c = chrome(localeOf());

    if (!current) {
      root.innerHTML = `<p class="dp__waiting">${escapeHtml(c.waiting)}</p>`;
      return;
    }

    const results = current.results ?? [];
    const total = current.total ?? results.length;
    const offset = current.offset ?? 0;
    const limit = current.limit ?? results.length;

    const cards =
      results.length === 0
        ? `<p class="dp__empty">${escapeHtml(c.empty)}</p>`
        : results
            .map((hit, i) => {
              const badges = (hit.formats ?? [])
                .slice(0, 4)
                .map((f) => `<span class="dp__badge">${escapeHtml(f)}</span>`)
                .join("");
              const desc = hit.description
                ? `<span class="dp__desc">${escapeHtml(hit.description.slice(0, 240))}</span>`
                : "";
              return `<button type="button" class="dp__card" data-index="${i}">
                <span class="dp__title">${escapeHtml(hit.title ?? "")}</span>
                ${hit.publisher ? `<span class="dp__publisher">${escapeHtml(hit.publisher)}</span>` : ""}
                ${desc}
                ${badges ? `<span class="dp__badges">${badges}</span>` : ""}
              </button>`;
            })
            .join("");

    const facets = current.facets ?? {};
    const facetBlocks = Object.entries(facets)
      .filter(([key, f]) => FACET_FILTER_INPUT[key] && (f.values?.length ?? 0) > 0)
      .map(([key, f]) => {
        const items = (f.values ?? [])
          .map((v) => {
            const active = isActive(key, v.value);
            const label = v.label ?? v.value;
            return `<button type="button" class="dp__facet-value" data-facet="${escapeHtml(key)}" data-value="${escapeHtml(v.value)}" aria-pressed="${active}">
              <span class="dp__facet-label">${escapeHtml(label)}</span>
              <span class="dp__facet-count">${v.count}</span>
            </button>`;
          })
          .join("");
        return `<div class="dp__facet">
          <p class="dp__facet-title">${escapeHtml(c.facetTitle(key))}</p>
          ${items}
        </div>`;
      })
      .join("");

    const hasApplied = Object.keys(current.applied ?? {}).length > 0;
    const from = total === 0 ? 0 : offset + 1;
    const to = offset + results.length;

    root.innerHTML = `
      ${busy ? `<p class="dp__loading">${escapeHtml(c.loading)}</p>` : ""}
      ${failed ? `<p class="dp__error">${escapeHtml(c.error)}</p>` : ""}
      <div class="dp__header">
        <span class="dp__count">${escapeHtml(c.hits(total))}</span>
        ${hasApplied ? `<button type="button" class="dp__clear" id="dp-clear">${escapeHtml(c.clear)}</button>` : ""}
      </div>
      <div class="dp__layout">
        ${facetBlocks ? `<aside class="dp__sidebar"><p class="dp__facets-title">${escapeHtml(c.filters)}</p>${facetBlocks}</aside>` : ""}
        <div class="dp__results">${cards}
          ${
            total > limit
              ? `<div class="dp__pager">
                  <button type="button" class="dp__page-btn" id="dp-prev" ${offset === 0 || busy ? "disabled" : ""}>${escapeHtml(c.prev)}</button>
                  <span class="dp__count">${escapeHtml(c.pageOf(from, to, total))}</span>
                  <button type="button" class="dp__page-btn" id="dp-next" ${!current.has_more || busy ? "disabled" : ""}>${escapeHtml(c.next)}</button>
                </div>`
              : ""
          }
        </div>
      </div>`;

    root.querySelectorAll<HTMLButtonElement>(".dp__card").forEach((btn) => {
      btn.addEventListener("click", () => {
        const hit = results[Number(btn.dataset.index)];
        if (hit?.dataportal_url) void host.openLink?.({ url: hit.dataportal_url });
      });
    });
    root.querySelectorAll<HTMLButtonElement>(".dp__facet-value").forEach((btn) => {
      btn.addEventListener("click", () => {
        toggleFacet(btn.dataset.facet ?? "", btn.dataset.value ?? "");
      });
    });
    doc.getElementById("dp-clear")?.addEventListener("click", () => {
      reinvoke({ offset: 0, ...(current?.limit ? { limit: current.limit } : {}) });
    });
    doc.getElementById("dp-prev")?.addEventListener("click", () => {
      reinvoke({ ...appliedNow(), offset: Math.max(0, offset - limit), limit });
    });
    doc.getElementById("dp-next")?.addEventListener("click", () => {
      reinvoke({ ...appliedNow(), offset: offset + limit, limit });
    });
  };

  const accept = (structuredContent: unknown): void => {
    const sc = parse(structuredContent);
    if (!sc) return;
    current = sc;
    failed = false;
    render();
  };

  host.ontoolresult = (params) => accept(params.structuredContent);
  // Initial render from any already-present display data (host replay).
  const replay = host.getDisplayData?.()?.structuredContent;
  if (replay !== undefined) accept(replay);
  render();
}
