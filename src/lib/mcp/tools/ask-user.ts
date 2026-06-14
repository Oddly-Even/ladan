/**
 * `ask_user` tool kind — ask the user ONE multiple-choice question when a request
 * is ambiguous, instead of guessing. The calling model passes the question text
 * and the option list as tool input; the user's pick is fed back to the model so
 * it can proceed precisely.
 *
 * Three rendering paths, picked per client at call time (see the handler):
 *   1. **MCP elicitation** (preferred, core spec) — when the connected client
 *      declared the `elicitation` capability AND the session can carry a
 *      server→client roundtrip (see `enableElicitation` / `route.ts`), the
 *      handler sends an `elicitation/create` request and the client renders a
 *      native form. accept / decline / cancel all map to model-readable text.
 *   2. **MCP Apps card** (SEP-1865, progressive enhancement) — hosts that
 *      support the Apps extension render the interactive `ui://knowledge/ask_user`
 *      card from `structuredContent`; the widget re-invokes this tool with
 *      `selected` set when the user picks, and that second result's text
 *      ("User selected: …") is what the model reads.
 *   3. **Plain text** — any other host reads the question + options as text.
 *
 * Like `apps_demo_greeting`, this kind has no backend dependencies (no DB rows,
 * embeddings, models, or object storage): the model supplies everything shown.
 * It is content-free, read-only, and REST-excluded, with no case where it
 * shouldn't be available, so it is exposed unconditionally on the grant chat
 * surface and every end-user template (no opt-in toggle). Uses the official
 * `@modelcontextprotocol/
 * ext-apps` SDK for the card path:
 *   - server side: `registerAppTool` / `registerAppResource` (this file)
 *   - view side: the `App` client, bundled from `src/mcp-apps/ask-user/entry.ts`.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ElicitResultSchema } from "@modelcontextprotocol/sdk/types.js";
import type { ElicitRequestFormParams, ElicitResult } from "@modelcontextprotocol/sdk/types.js";
import { registerAppResource, registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { AppLocale } from "@/i18n/routing";
import { elicitationStrings } from "@/lib/mcp/i18n/elicitation-strings";
import type { ToolDefinition } from "@/lib/mcp/types";
import { loadAppBundle, MCP_APP_MIME_TYPE } from "@/lib/mcp/apps/bundle";
import { ASK_USER_APP_CSS } from "@/lib/mcp/apps/host-css";
import { ASK_USER_TOOL_NAME } from "@/mcp-apps/ask-user/view";

export const ASK_USER_KIND = "ask_user" as const;

export { MCP_APP_MIME_TYPE };
export const ASK_USER_RESOURCE_URI = "ui://knowledge/ask_user";
export { ASK_USER_TOOL_NAME };

const AskUserOptionSchema = z.object({
  label: z.string().min(1).max(120).describe("Short choice label shown as a button."),
  value: z
    .string()
    .min(1)
    .max(200)
    .describe("The value returned to you when the user picks this option."),
  description: z.string().max(300).optional().describe("Optional one-line note under the label."),
});

export const AskUserInputSchema = z.object({
  question: z.string().min(1).max(500).describe("The single question to ask the user."),
  options: z
    .array(AskUserOptionSchema)
    .min(1)
    .max(8)
    .describe(
      "The 1–8 choices to present to the user. Use a single option (with allowOther false) to confirm the only valid value — e.g. the one entity the data covers — rather than padding the list with a filler choice.",
    ),
  allowOther: z
    .boolean()
    .default(true)
    .describe(
      "Show a free-text field so the user can answer with something not in the list. Set to FALSE when your options are already the COMPLETE set of valid answers — e.g. the only values present in the data — and do not add a catch-all 'other'/'different' option: there is nothing else you could resolve, so an escape field would only invite an unanswerable answer.",
    ),
  selected: z
    .string()
    .optional()
    .describe(
      "Internal: the user's chosen value. The widget sets this when it re-invokes the tool; do not set it on the first call.",
    ),
});

export const AskUserOutputSchema = z.object({
  question: z.string(),
  options: z.array(AskUserOptionSchema),
  allowOther: z.boolean(),
  selected: z.string().optional(),
  /**
   * Live wire name of this tool, stamped on the first-call card render so the
   * widget re-invokes the correct tool under a rename. Omitted on the
   * elicitation path (no card) and the re-invoke response.
   */
  toolName: z.string().optional(),
});

const DEFAULT_TITLE = "Ask the user a multiple-choice question";
const DEFAULT_DESCRIPTION =
  "Ask the user ONE multiple-choice question when you need their input to proceed — to disambiguate an unclear request, confirm before acting, or have them choose among options when the search results span unrelated topics. Provide the question and 1–8 options (a single option, with allowOther false, confirms the only valid value); the user's pick is returned to you. Prefer this over guessing. Elicitation-capable clients render a native form; MCP Apps hosts render an interactive card; other hosts show the question and options as text.";

const ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

export function loadAskUserAppBundle(): string {
  return loadAppBundle("ask-user");
}

/** The self-contained HTML the `ui://` resource serves (bundle inlined). */
export function askUserAppHtml(): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>AskUser</title>
    <style>${ASK_USER_APP_CSS}</style>
  </head>
  <body>
    <main id="ask_user" data-mcp-app="knowledge/ask_user">
      <p class="ask_user__waiting">…</p>
    </main>
    <script>${loadAskUserAppBundle()}</script>
  </body>
</html>
`;
}

export type AskUserOption = z.infer<typeof AskUserOptionSchema>;
export type AskUserInput = z.infer<typeof AskUserInputSchema>;

/** Plain-text fallback for hosts without MCP Apps — the model can still act. */
function fallbackText(question: string, options: AskUserOption[], allowOther: boolean): string {
  const lines = [question, ""];
  options.forEach((o, i) => {
    lines.push(`${i + 1}. ${o.label}${o.description ? ` — ${o.description}` : ""} [${o.value}]`);
  });
  if (allowOther)
    lines.push(`${options.length + 1}. (other — the user may type a free-text answer)`);
  return lines.join("\n");
}

/**
 * Pure result builder for the ask_user tool, shared by the registered handler
 * and unit tests. On the first call (`selected` unset) it returns the question
 * + options as a text fallback plus the `structuredContent` the widget renders.
 * On the widget's re-invocation (`selected` set) it returns the "User
 * selected: …" text the model reads, resolving the option label.
 */
export function buildAskUserResult(input: AskUserInput): {
  content: Array<{ type: "text"; text: string }>;
  structuredContent: {
    question: string;
    options: AskUserOption[];
    allowOther: boolean;
    selected?: string;
  };
} {
  const { question, options, allowOther, selected } = input;
  if (selected !== undefined) {
    const match = options.find((o) => o.value === selected);
    const text = match
      ? `User selected: ${match.label} (${selected})`
      : `User answered: ${selected}`;
    return {
      content: [{ type: "text", text }],
      structuredContent: { question, options, allowOther, selected },
    };
  }
  return {
    content: [{ type: "text", text: fallbackText(question, options, allowOther) }],
    structuredContent: { question, options, allowOther },
  };
}

/** Property keys in the elicitation form schema (and the response `content`). */
const ASK_USER_CHOICE_KEY = "choice";
const ASK_USER_OTHER_KEY = "other";

/**
 * Build the MCP elicitation (form mode) request params for an ask_user question.
 * The option list maps to a titled single-select (`oneOf` of `{const,title}`),
 * preserving each option's value + label. The wire `oneOf` entry has no slot for a
 * per-option description, so an option's note is folded into its `title`
 * (`"Label — note"`) — that keeps the note next to the choice without repeating the
 * whole option list in the `message` (which the client already renders from the
 * schema). The `message` is therefore just the question. When `allowOther` is set,
 * an optional free-text `other` field is added and nothing is strictly required (the
 * user may answer via either field). Field labels come from the deployment locale.
 */
export function askUserElicitParams(
  input: AskUserInput,
  locale?: AppLocale,
): ElicitRequestFormParams {
  const { question, options, allowOther } = input;
  const strings = elicitationStrings(locale);
  const properties: ElicitRequestFormParams["requestedSchema"]["properties"] = {
    [ASK_USER_CHOICE_KEY]: {
      type: "string",
      title: strings.answerTitle,
      oneOf: options.map((o) => ({
        const: o.value,
        title: o.description ? `${o.label} — ${o.description}` : o.label,
      })),
    },
  };
  if (allowOther) {
    properties[ASK_USER_OTHER_KEY] = {
      type: "string",
      title: strings.otherTitle,
      description: strings.otherDescription,
    };
  }
  return {
    mode: "form",
    message: question,
    requestedSchema: {
      type: "object",
      properties,
      ...(allowOther ? {} : { required: [ASK_USER_CHOICE_KEY] }),
    },
  };
}

/**
 * Map an `ElicitResult` to the ask_user tool result the model reads. An accepted
 * choice (or free-text `other`) resolves through `buildAskUserResult` so the
 * "User selected: …" wording is shared with the MCP Apps re-invoke path.
 * decline / cancel / empty-accept return a short status line so the model can
 * react (offer alternatives, ask again).
 */
export function askUserResultFromElicit(
  res: ElicitResult,
  input: AskUserInput,
): ReturnType<typeof buildAskUserResult> {
  if (res.action === "accept") {
    const content = res.content ?? {};
    const rawChoice = content[ASK_USER_CHOICE_KEY];
    const choice = typeof rawChoice === "string" ? rawChoice : undefined;
    const rawOther = content[ASK_USER_OTHER_KEY];
    const other = typeof rawOther === "string" ? rawOther.trim() : "";
    const selected = choice ?? (other.length > 0 ? other : undefined);
    if (selected !== undefined) return buildAskUserResult({ ...input, selected });
  }
  const text =
    res.action === "decline"
      ? "User declined to answer the question."
      : "User dismissed the question without answering.";
  return {
    content: [{ type: "text", text }],
    structuredContent: {
      question: input.question,
      options: input.options,
      allowOther: input.allowOther,
    },
  };
}

export type BuildAskUserArgs = {
  toolName: string;
  title?: string;
  description?: string;
  /**
   * Allow the handler to use real MCP elicitation when the connected client
   * declared the capability. Set by the route only on a session whose transport
   * can carry a server→client roundtrip (the SSE-mode hot session, or the
   * in-memory playground). Left false on transports that can't (HTTP JSON-
   * response mode, OAuth stateless reconstitute) — there ask_user falls back to
   * the MCP Apps card / text.
   */
  enableElicitation?: boolean;
  /**
   * Deployment locale for the elicitation form's static field labels ("Answer" /
   * "Other"). Resolved from `ctx.locale` at the materialize call site; falls back to
   * `MCP_DEFAULT_LOCALE` inside the builder when absent.
   */
  locale?: AppLocale;
};

export function buildAskUserTool(args: BuildAskUserArgs): ToolDefinition {
  const title = args.title ?? DEFAULT_TITLE;
  const description = args.description ?? DEFAULT_DESCRIPTION;
  return {
    name: args.toolName,
    title,
    description,
    annotations: ANNOTATIONS,
    inputSchema: AskUserInputSchema.shape,
    register(server: McpServer) {
      registerAppResource(
        server,
        "ask_user",
        ASK_USER_RESOURCE_URI,
        {
          title: "AskUser",
          description: "Interactive multiple-choice card for the ask_user tool.",
        },
        (uri) => ({
          contents: [{ uri: uri.href, mimeType: MCP_APP_MIME_TYPE, text: askUserAppHtml() }],
        }),
      );
      registerAppTool(
        server,
        args.toolName,
        {
          title,
          description,
          inputSchema: AskUserInputSchema.shape,
          outputSchema: AskUserOutputSchema.shape,
          annotations: ANNOTATIONS,
          _meta: { ui: { resourceUri: ASK_USER_RESOURCE_URI } },
        },
        async (input: AskUserInput, extra) => {
          // MCP Apps widget re-invoke: the user already picked in the card.
          if (input.selected !== undefined) return buildAskUserResult(input);

          // Preferred path: real MCP elicitation. Gated on (a) a session that can
          // carry a server→client roundtrip and (b) the client having declared
          // the elicitation capability. `extra.sendRequest` auto-threads
          // `relatedRequestId` so the request lands on this tool-call's stream.
          if (args.enableElicitation && server.server.getClientCapabilities()?.elicitation) {
            try {
              const res = await extra.sendRequest(
                { method: "elicitation/create", params: askUserElicitParams(input, args.locale) },
                ElicitResultSchema,
                { signal: extra.signal },
              );
              return askUserResultFromElicit(res, input);
            } catch {
              // Roundtrip unsupported / timed out / cancelled at the transport
              // level → fall through to the card / text path below.
            }
          }

          // MCP Apps hosts render the ui:// card from `structuredContent`; plain
          // hosts read the text fallback. Stamp the live wire name so the card's
          // re-invoke targets the right tool under a rename / namespace prefix.
          const card = buildAskUserResult(input);
          return {
            ...card,
            structuredContent: { ...card.structuredContent, toolName: args.toolName },
          };
        },
      );
    },
  };
}
