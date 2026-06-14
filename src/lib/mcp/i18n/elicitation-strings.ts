/**
 * Localized scaffolding strings for MCP `elicitation/create` forms.
 *
 * These are the static field labels, option labels, and prompt notes Ladan puts on
 * the elicitation `requestedSchema` / `message` (e.g. the `ask_user` "Answer"/"Other"
 * fields, the management-confirm "Confirm" / "Yes, proceed" / "Cancel" buttons). The
 * connected client renders them verbatim, so on a Swedish deployment they must be
 * Swedish — the same reasoning as the tool *titles* in `tool-titles.ts`.
 *
 * Like the tool titles, these are deliberately NOT in the next-intl operator-UI
 * catalogs (sv.json/en.json): they ship over the MCP wire, server-side, outside any
 * request locale. The deployment picks one locale via `MCP_DEFAULT_LOCALE`; the
 * elicitation builders resolve the set here and pass `ctx.locale` through.
 *
 * The model-supplied parts of an elicitation (the `ask_user` question + per-option
 * labels, a management op's confirm summary) are NOT here — they already arrive in
 * the user's language. Only the fixed chrome lives in this module.
 */
import type { AppLocale } from "@/i18n/routing";
import { loadConfig } from "@/lib/config";

export type ElicitStrings = {
  /** `ask_user` single-select field title. */
  answerTitle: string;
  /** `ask_user` free-text ("other") field title. */
  otherTitle: string;
  /** `ask_user` free-text field hint. */
  otherDescription: string;
  /** management-confirm single-select field title. */
  confirmTitle: string;
  /** management-confirm accept option label. */
  confirmYes: string;
  /** management-confirm cancel option label. */
  confirmCancel: string;
  /** management-confirm message note for destructive actions. */
  destructiveNote: string;
  /** management-confirm message note for non-destructive changes. */
  nonDestructiveNote: string;
};

const EN: ElicitStrings = {
  answerTitle: "Answer",
  otherTitle: "Other",
  otherDescription: "Free-text answer if none of the choices fit.",
  confirmTitle: "Confirm",
  confirmYes: "Yes, proceed",
  confirmCancel: "Cancel",
  destructiveNote: "This cannot be undone. Confirm to proceed.",
  nonDestructiveNote: "Confirm to apply this change.",
};

const SV: ElicitStrings = {
  answerTitle: "Svar",
  otherTitle: "Annat svar",
  otherDescription: "Skriv ett eget svar om inget av alternativen passar.",
  confirmTitle: "Bekräfta",
  confirmYes: "Ja, fortsätt",
  confirmCancel: "Avbryt",
  destructiveNote: "Detta går inte att ångra. Bekräfta för att fortsätta.",
  nonDestructiveNote: "Bekräfta för att tillämpa ändringen.",
};

/**
 * The elicitation scaffolding strings for a locale. Falls back to the deployment
 * default (`MCP_DEFAULT_LOCALE`) when the caller has no explicit locale in scope.
 */
export function elicitationStrings(locale?: AppLocale): ElicitStrings {
  const l = locale ?? loadConfig().MCP_DEFAULT_LOCALE;
  return l === "sv" ? SV : EN;
}
