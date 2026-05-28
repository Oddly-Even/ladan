/**
 * Pure DOM glue for the search-results MCP App view — free of the
 * `@modelcontextprotocol/ext-apps` SDK and browser globals at module load so
 * it can be unit-tested. `entry.ts` wires a real `App` to it: it renders the
 * tool's `structuredContent.hits` as cards and opens a hit's source via the
 * host (`app.openLink`) when a card is clicked.
 */
export type SearchCard = { title: string; uri: string; score?: number; snippet?: string };

/** The slice of the SDK `App` this glue needs — kept minimal for testing. */
export type SearchHostApp = {
  ontoolresult?: (params: { structuredContent?: unknown }) => void;
  openLink: (params: { url: string }) => Promise<unknown>;
  /** Host context (theme, locale, …) captured during the handshake. */
  getHostContext?: () => { locale?: string } | undefined;
};

/**
 * Chrome strings adapt to the host's locale (BCP-47). Card content is source
 * material, not chrome — left untouched. Mirrors the grounding tool's `sv`
 * prefix check.
 */
function emptyLabel(locale: string | undefined): string {
  return locale?.toLowerCase().startsWith("sv") ? "Inga resultat." : "No results.";
}

export function cardsFrom(structuredContent: unknown): SearchCard[] {
  const sc = structuredContent as { hits?: unknown } | undefined;
  if (!sc || !Array.isArray(sc.hits)) return [];
  const cards: SearchCard[] = [];
  for (const raw of sc.hits) {
    const hit = raw as { title?: unknown; uri?: unknown; score?: unknown; snippet?: unknown };
    if (typeof hit.title !== "string" || typeof hit.uri !== "string") continue;
    cards.push({
      title: hit.title,
      uri: hit.uri,
      score: typeof hit.score === "number" ? hit.score : undefined,
      snippet: typeof hit.snippet === "string" ? hit.snippet : undefined,
    });
  }
  return cards;
}

export function attachSearchResults(app: SearchHostApp, doc: Document): void {
  app.ontoolresult = (params) => {
    const container = doc.getElementById("results");
    if (!container) return;
    container.textContent = "";

    const cards = cardsFrom(params.structuredContent);
    if (cards.length === 0) {
      const empty = doc.createElement("p");
      empty.id = "empty";
      empty.textContent = emptyLabel(app.getHostContext?.()?.locale);
      container.appendChild(empty);
      return;
    }

    for (const card of cards) {
      const el = doc.createElement("button");
      el.type = "button";
      el.className = "result-card";
      el.dataset.uri = card.uri;

      const title = doc.createElement("span");
      title.className = "result-title";
      title.textContent = card.title;
      el.appendChild(title);

      if (card.snippet) {
        const snippet = doc.createElement("span");
        snippet.className = "result-snippet";
        snippet.textContent = card.snippet;
        el.appendChild(snippet);
      }

      // Cards open their source through the host, which routes the action
      // through the same audit/consent path as any tool call.
      el.addEventListener("click", () => void app.openLink({ url: card.uri }));
      container.appendChild(el);
    }
  };
}
