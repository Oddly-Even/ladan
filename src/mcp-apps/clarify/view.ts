/**
 * Pure DOM glue for the clarify MCP App view — free of the
 * `@modelcontextprotocol/ext-apps` SDK and browser globals at module load so it
 * can be unit-tested in jsdom. `entry.ts` wires a real `App` to it.
 *
 * Renders the `structuredContent` the `clarify` tool returns: a question plus a
 * list of option buttons (and, when `allowOther`, a free-text field). Picking an
 * option re-invokes the tool with `selected` set, which both informs the model
 * and re-renders this card into a confirmed state.
 *
 * Known limitation: the callback hardcodes the default wire name `clarify`
 * (`CLARIFY_TOOL_NAME`). If an operator renames the tool, or it is exposed under
 * a unified-server namespace prefix (`prefix__clarify`), the callback name won't
 * match. This mirrors the greeting-card demo's `GREETING_TOOL_NAME` and is
 * accepted for v1; a later pass can thread the live wire name in via
 * `structuredContent`.
 */

export const CLARIFY_TOOL_NAME = "clarify";

export type ClarifyOption = { label: string; value: string; description?: string };

type StructuredContent = {
  question?: string;
  options?: ClarifyOption[];
  allowOther?: boolean;
  selected?: string;
};

/** Minimal app-bridge surface this view needs. Mirrors greeting-card/view. */
export type ClarifyHost = {
  ontoolresult?: (params: { structuredContent?: unknown }) => void;
  getDisplayData?: () => { structuredContent?: unknown } | undefined;
  /** Host context (theme, locale, …) captured during the handshake. */
  getHostContext?: () => { locale?: string } | undefined;
  callServerTool: (params: {
    name: string;
    arguments?: Record<string, unknown>;
  }) => Promise<{ structuredContent?: unknown }>;
};

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Chrome strings adapt to the host locale (BCP-47). Mirrors search-results. */
function chrome(locale: string | undefined) {
  const sv = locale?.toLowerCase().startsWith("sv");
  return {
    otherPlaceholder: sv ? "Annat svar…" : "Other answer…",
    submit: sv ? "Skicka" : "Submit",
    chose: sv ? "Du valde:" : "You chose:",
    waiting: sv ? "Inväntar fråga…" : "Waiting for a question…",
  };
}

function parse(structuredContent: unknown): StructuredContent {
  const sc = structuredContent as StructuredContent | undefined;
  if (!sc || typeof sc !== "object") return {};
  const options = Array.isArray(sc.options)
    ? sc.options.filter(
        (o): o is ClarifyOption =>
          !!o && typeof o.label === "string" && typeof o.value === "string",
      )
    : [];
  return {
    question: typeof sc.question === "string" ? sc.question : undefined,
    options,
    allowOther: sc.allowOther !== false,
    selected: typeof sc.selected === "string" ? sc.selected : undefined,
  };
}

export function attachClarifyApp(host: ClarifyHost, doc: Document): void {
  const localeOf = () => host.getHostContext?.()?.locale;
  let current: StructuredContent = {};

  const choose = (value: string): void => {
    if (!value) return;
    void host
      .callServerTool({
        name: CLARIFY_TOOL_NAME,
        arguments: {
          question: current.question ?? "",
          options: current.options ?? [],
          allowOther: current.allowOther ?? true,
          selected: value,
        },
      })
      .then((result) => {
        const sc = parse(result.structuredContent);
        render(sc.question || sc.options?.length ? sc : { ...current, selected: value });
      });
  };

  const render = (sc: StructuredContent): void => {
    const root = doc.getElementById("clarify");
    if (!root) return;
    current = sc;
    const c = chrome(localeOf());

    // Confirmed state — the user has picked.
    if (sc.selected !== undefined) {
      const match = (sc.options ?? []).find((o) => o.value === sc.selected);
      const shown = match?.label ?? sc.selected;
      root.innerHTML = `<p class="clarify__chosen"><span class="clarify__chosen-label">${escapeHtml(
        c.chose,
      )}</span> ${escapeHtml(shown)}</p>`;
      return;
    }

    const options = sc.options ?? [];
    if (!sc.question || options.length === 0) {
      root.innerHTML = `<p class="clarify__waiting">${escapeHtml(c.waiting)}</p>`;
      return;
    }

    const buttons = options
      .map(
        (o) => `
        <button class="clarify-option" type="button" data-value="${escapeHtml(o.value)}">
          <span class="clarify-option__label">${escapeHtml(o.label)}</span>
          ${o.description ? `<span class="clarify-option__desc">${escapeHtml(o.description)}</span>` : ""}
        </button>`,
      )
      .join("");

    const other = sc.allowOther
      ? `
      <div class="clarify__other">
        <input id="clarify-other" type="text" placeholder="${escapeHtml(c.otherPlaceholder)}" />
        <button id="clarify-other-submit" type="button">${escapeHtml(c.submit)}</button>
      </div>`
      : "";

    root.innerHTML = `
      <p class="clarify__question">${escapeHtml(sc.question)}</p>
      <div class="clarify__options">${buttons}</div>
      ${other}`;

    root.querySelectorAll<HTMLButtonElement>(".clarify-option").forEach((btn) => {
      btn.addEventListener("click", () => choose(btn.dataset.value ?? ""));
    });

    if (sc.allowOther) {
      const input = doc.getElementById("clarify-other") as HTMLInputElement | null;
      const submit = () => choose(input?.value.trim() ?? "");
      doc.getElementById("clarify-other-submit")?.addEventListener("click", submit);
      input?.addEventListener("keydown", (e) => {
        if ((e as KeyboardEvent).key === "Enter") submit();
      });
    }
  };

  host.ontoolresult = (params) => render(parse(params.structuredContent));
  // Initial render from any already-present display data (host replay).
  render(parse(host.getDisplayData?.()?.structuredContent));
}
