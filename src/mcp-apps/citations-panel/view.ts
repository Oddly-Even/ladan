/**
 * Pure DOM glue for the citations-panel MCP App view — renders the uniform
 * `structuredContent.citations` contract (overview / research / qa) as
 * clickable source cards, plus the groundedness verdict when present. The
 * synthesized answer itself is the tool's text channel (the host shows it as
 * model output); this panel is the source list. Render-only except
 * `openLink` on a card click. jsdom-testable; `entry.ts` wires a real `App`.
 */

type Citation = {
  n?: number;
  title?: string;
  source_url?: string | null;
  section?: string | null;
  page_range?: string | null;
  score?: number;
  authority_tier?: string | null;
};

type Groundedness = { score?: number };

type Payload = { citations?: Citation[]; groundedness?: Groundedness; source_count?: number };

export type CitationsPanelHost = {
  ontoolresult?: (params: { structuredContent?: unknown }) => void;
  getDisplayData?: () => { structuredContent?: unknown } | undefined;
  getHostContext?: () => { locale?: string } | undefined;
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
    waiting: sv ? "Inväntar källor…" : "Waiting for sources…",
    empty: sv ? "Inga källor." : "No sources.",
    sources: (n: number) => (sv ? `${n} källor` : `${n} sources`),
    oneSource: sv ? "1 källa" : "1 source",
    groundedness: (pct: number) => (sv ? `Grundadhet ${pct}%` : `Groundedness ${pct}%`),
  };
}

function parse(structuredContent: unknown): Payload | undefined {
  const sc = structuredContent as Payload | undefined;
  if (!sc || typeof sc !== "object" || !Array.isArray(sc.citations)) return undefined;
  return sc;
}

export function attachCitationsPanelApp(host: CitationsPanelHost, doc: Document): void {
  const localeOf = () => host.getHostContext?.()?.locale;
  let current: Payload | undefined;

  const render = (): void => {
    const root = doc.getElementById("citations");
    if (!root) return;
    const c = chrome(localeOf());

    if (!current) {
      root.innerHTML = `<p class="app__waiting">${escapeHtml(c.waiting)}</p>`;
      return;
    }
    const citations = current.citations ?? [];
    if (citations.length === 0) {
      root.innerHTML = `<p class="app__waiting">${escapeHtml(c.empty)}</p>`;
      return;
    }

    const count = citations.length === 1 ? c.oneSource : c.sources(citations.length);
    const grounded =
      typeof current.groundedness?.score === "number"
        ? `<span class="cit__grounded">${escapeHtml(c.groundedness(Math.round(current.groundedness.score * 100)))}</span>`
        : "";

    const cards = citations
      .map((cit, i) => {
        const meta = [cit.section, cit.page_range, cit.authority_tier]
          .filter((v): v is string => typeof v === "string" && v.length > 0)
          .map((v) => escapeHtml(v))
          .join(" · ");
        const clickable = typeof cit.source_url === "string" && cit.source_url.length > 0;
        return `<button type="button" class="cit__card" data-index="${i}" ${clickable ? "" : "disabled"}>
          <span class="cit__n">[${cit.n ?? i + 1}]</span>
          <span class="cit__body">
            <span class="cit__title">${escapeHtml(cit.title ?? "")}</span>
            ${meta ? `<span class="cit__meta">${meta}</span>` : ""}
          </span>
        </button>`;
      })
      .join("");

    root.innerHTML = `
      <div class="cit__header">
        <span class="cit__count">${escapeHtml(count)}</span>
        ${grounded}
      </div>
      <div class="cit__list">${cards}</div>`;

    root.querySelectorAll<HTMLButtonElement>(".cit__card").forEach((btn) => {
      btn.addEventListener("click", () => {
        const cit = citations[Number(btn.dataset.index)];
        if (cit?.source_url) void host.openLink?.({ url: cit.source_url });
      });
    });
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
