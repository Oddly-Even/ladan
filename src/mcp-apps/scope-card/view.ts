/**
 * Pure DOM glue for the scope-card MCP App view — renders `describe_scope`'s
 * `structuredContent` ({ count, knowledge_spaces }) as one card per knowledge
 * space: name, description, content counts, example questions, and datasets.
 * Render-only (no tool calls). jsdom-testable; `entry.ts` wires a real `App`.
 */

type Dataset = { name?: string; columns?: unknown[]; dimensions?: unknown[] };

type KnowledgeSpace = {
  name?: string;
  description?: string | null;
  example_questions?: string[];
  document_count?: number;
  content_types?: Record<string, number>;
  last_updated?: string | null;
  datasets?: Dataset[];
};

type Payload = { count?: number; knowledge_spaces?: KnowledgeSpace[] };

export type ScopeCardHost = {
  ontoolresult?: (params: { structuredContent?: unknown }) => void;
  getDisplayData?: () => { structuredContent?: unknown } | undefined;
  getHostContext?: () => { locale?: string } | undefined;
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
    waiting: sv ? "Inväntar svar…" : "Waiting for a result…",
    documents: (n: number) => (sv ? `${n} dokument` : `${n} documents`),
    examples: sv ? "Exempel på frågor" : "Example questions",
    datasets: sv ? "Datamängder" : "Datasets",
    empty: sv ? "Inga kunskapsytor." : "No knowledge spaces.",
  };
}

function parse(structuredContent: unknown): Payload | undefined {
  const sc = structuredContent as Payload | undefined;
  if (!sc || typeof sc !== "object" || !Array.isArray(sc.knowledge_spaces)) return undefined;
  return sc;
}

export function attachScopeCardApp(host: ScopeCardHost, doc: Document): void {
  const localeOf = () => host.getHostContext?.()?.locale;
  let current: Payload | undefined;

  const render = (): void => {
    const root = doc.getElementById("scope-card");
    if (!root) return;
    const c = chrome(localeOf());

    if (!current) {
      root.innerHTML = `<p class="app__waiting">${escapeHtml(c.waiting)}</p>`;
      return;
    }
    const spaces = current.knowledge_spaces ?? [];
    if (spaces.length === 0) {
      root.innerHTML = `<p class="app__waiting">${escapeHtml(c.empty)}</p>`;
      return;
    }

    root.innerHTML = spaces
      .map((space) => {
        const counts: string[] = [];
        if (space.document_count !== undefined) counts.push(c.documents(space.document_count));
        for (const [type, n] of Object.entries(space.content_types ?? {})) {
          counts.push(`${type}: ${n}`);
        }
        const questions = (space.example_questions ?? [])
          .map((q) => `<li>${escapeHtml(q)}</li>`)
          .join("");
        const datasets = (space.datasets ?? [])
          .map((d) => `<span class="scope__chip">${escapeHtml(d.name ?? "")}</span>`)
          .join("");
        return `<section class="scope__card">
          <p class="scope__name">${escapeHtml(space.name ?? "")}</p>
          ${space.description ? `<p class="scope__desc">${escapeHtml(space.description)}</p>` : ""}
          ${counts.length > 0 ? `<p class="scope__counts">${escapeHtml(counts.join(" · "))}</p>` : ""}
          ${questions ? `<p class="scope__subtitle">${escapeHtml(c.examples)}</p><ul class="scope__questions">${questions}</ul>` : ""}
          ${datasets ? `<p class="scope__subtitle">${escapeHtml(c.datasets)}</p><p class="scope__chips">${datasets}</p>` : ""}
        </section>`;
      })
      .join("");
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
