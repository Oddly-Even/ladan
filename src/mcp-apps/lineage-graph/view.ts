/**
 * Pure DOM glue for the lineage-graph MCP App view — renders `get_lineage`'s
 * `structuredContent` ({ found, chunk?, document?, collection?, data_source?,
 * crawl_source?, crawl_run?, crawl_run_pages? }) as a vertical provenance
 * chain, one card per level in canonical origin→chunk order. Render-only.
 * jsdom-testable; `entry.ts` wires a real `App`.
 */

type Level = Record<string, unknown>;

type Payload = {
  found?: boolean;
  source?: Level;
  last_crawl_run?: Level;
  collection?: Level;
  document?: Level;
  file?: Level;
  chunk?: Level;
  crawl_history?: Level[];
};

export type LineageGraphHost = {
  ontoolresult?: (params: { structuredContent?: unknown }) => void;
  getDisplayData?: () => { structuredContent?: unknown } | undefined;
  getHostContext?: () => { locale?: string } | undefined;
};

/** Origin-first display order: where it came from down to the chunk itself. */
const LEVEL_ORDER = [
  "source",
  "last_crawl_run",
  "collection",
  "document",
  "file",
  "chunk",
] as const;

/** Fields worth showing per level, in preference order. */
const PREFERRED_FIELDS = [
  "title",
  "name",
  "kind",
  "url",
  "slug",
  "status",
  "pages_count",
  "started_at",
  "finished_at",
  "crawled_at",
  "published_at",
  "section",
  "page_range",
  "id",
];

const MAX_FIELDS = 5;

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
    waiting: sv ? "Inväntar ursprung…" : "Waiting for lineage…",
    notFound: sv ? "Inget ursprung hittades." : "No lineage found.",
    fetches: (n: number) => (sv ? `${n} hämtningar` : `${n} fetches`),
    level: (key: string): string => {
      const labels: Record<string, [string, string]> = {
        source: ["Källa", "Source"],
        last_crawl_run: ["Senaste körning", "Last crawl run"],
        collection: ["Kunskapsyta", "Collection"],
        document: ["Dokument", "Document"],
        file: ["Fil", "File"],
        chunk: ["Textavsnitt", "Chunk"],
      };
      const pair = labels[key];
      return pair ? (sv ? pair[0] : pair[1]) : key;
    },
  };
}

function displayFields(level: Level): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const key of PREFERRED_FIELDS) {
    const value = level[key];
    if (value === undefined || value === null || typeof value === "object") continue;
    out.push([key, String(value)]);
    if (out.length >= MAX_FIELDS) break;
  }
  return out;
}

function parse(structuredContent: unknown): Payload | undefined {
  const sc = structuredContent as Payload | undefined;
  if (!sc || typeof sc !== "object" || typeof sc.found !== "boolean") return undefined;
  return sc;
}

export function attachLineageGraphApp(host: LineageGraphHost, doc: Document): void {
  const localeOf = () => host.getHostContext?.()?.locale;
  let current: Payload | undefined;

  const render = (): void => {
    const root = doc.getElementById("lineage");
    if (!root) return;
    const c = chrome(localeOf());

    if (!current) {
      root.innerHTML = `<p class="app__waiting">${escapeHtml(c.waiting)}</p>`;
      return;
    }
    if (!current.found) {
      root.innerHTML = `<p class="app__waiting">${escapeHtml(c.notFound)}</p>`;
      return;
    }

    const cards = LEVEL_ORDER.filter((key) => current![key]).map((key) => {
      const level = current![key] as Level;
      const fields = displayFields(level)
        .map(
          ([k, v]) =>
            `<div class="lineage__field"><span class="lineage__key">${escapeHtml(k)}</span><span class="lineage__value" title="${escapeHtml(v)}">${escapeHtml(v)}</span></div>`,
        )
        .join("");
      const pages =
        key === "last_crawl_run" && Array.isArray(current!.crawl_history)
          ? `<p class="lineage__pages">${escapeHtml(c.fetches(current!.crawl_history.length))}</p>`
          : "";
      return `<li class="lineage__level" data-level="${escapeHtml(key)}">
        <p class="lineage__label">${escapeHtml(c.level(key))}</p>
        ${fields}
        ${pages}
      </li>`;
    });

    root.innerHTML = `<ol class="lineage__chain">${cards.join("")}</ol>`;
  };

  const accept = (structuredContent: unknown): void => {
    const sc = parse(structuredContent);
    if (!sc) return;
    current = sc;
    render();
  };

  host.ontoolresult = (params) => accept(params.structuredContent);
  const replay = host.getDisplayData?.()?.structuredContent;
  if (replay !== undefined) accept(replay);
  render();
}
