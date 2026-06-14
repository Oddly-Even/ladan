/**
 * Destructive-action confirmation for management tools. Mirrors the `ask_user`
 * elicitation shape (a single-select `choice` with a titled `oneOf`) so the
 * operator playground's `reconstructForm` renders Yes/Cancel buttons and a
 * spec-compliant wire client fills `content.choice`. The `sendRequest` round
 * trip stays in `build.ts` (where `extra` is typed); this module only builds
 * the request params and interprets the result.
 */
import type {
  CallToolResult,
  ElicitRequestFormParams,
  ElicitResult,
} from "@modelcontextprotocol/sdk/types.js";
import type { AppLocale } from "@/i18n/routing";
import { elicitationStrings } from "@/lib/mcp/i18n/elicitation-strings";

const CHOICE_CONFIRM = "confirm";
const CHOICE_CANCEL = "cancel";

export function confirmElicitParams(
  summary: string,
  opts: { destructive: boolean; locale?: AppLocale } = { destructive: true },
): ElicitRequestFormParams {
  const strings = elicitationStrings(opts.locale);
  const properties: ElicitRequestFormParams["requestedSchema"]["properties"] = {
    choice: {
      type: "string",
      title: strings.confirmTitle,
      oneOf: [
        { const: CHOICE_CONFIRM, title: strings.confirmYes },
        { const: CHOICE_CANCEL, title: strings.confirmCancel },
      ],
    },
  };
  const note = opts.destructive ? strings.destructiveNote : strings.nonDestructiveNote;
  return {
    mode: "form",
    message: `${summary}\n\n${note}`,
    requestedSchema: {
      type: "object",
      properties,
      required: ["choice"],
    },
  };
}

export function isConfirmAccepted(res: ElicitResult): boolean {
  if (res.action !== "accept") return false;
  const choice = (res.content as Record<string, unknown> | undefined)?.choice;
  return choice === CHOICE_CONFIRM;
}

export function textResult(text: string, isError = false): CallToolResult {
  return { content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) };
}

/** Returned when elicitation isn't available and the caller didn't pass `confirm: true`. */
export function needsConfirmResult(summary: string, destructive = true): CallToolResult {
  const label = destructive ? "This is a destructive action" : "This change requires confirmation";
  return textResult(`${label}: ${summary} Re-call this tool with \`confirm: true\` to proceed.`);
}
