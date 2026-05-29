/**
 * Grounding template — one `get_chat_grounding` tool that returns today's
 * date plus operator-configured organization context. Companion to the
 * recommendation that a chat backend also injects today's date in its
 * system prompt (the MCP tool is belt-and-braces for clients that don't).
 *
 * Parameters are operator-managed via the existing parameter-form UI:
 *   - organization_name (required) — e.g. "Acme Corp"
 *   - language          — BCP-47 locale, drives weekday/month names
 *   - timezone          — IANA tz, drives the day boundary
 *   - extra_context     — free-form markdown appended verbatim
 *
 * `extra_context` is long-form by intent; the parameter UI currently
 * renders it as a single-line input. Adding a `multiline` hint to
 * `StringParam` is the next iteration.
 */
import { defineMcpTemplate } from "@/lib/mcp/templates";

export default defineMcpTemplate({
  id: "grounding",
  name: "Chat grounding",
  description:
    "Exposes get_chat_grounding — returns today's date and operator-configured organization context (name, language, timezone, free-form extras) so the chat LLM can answer date- and org-sensitive questions correctly.",
  tags: [{ key: "template:grounding", label: "Chat grounding", kind: "system" }],
  parameters: {
    organization_name: {
      type: "string",
      label: "Organization name",
      description: "Shown to the LLM as the deployment's organization. E.g. 'Acme Corp'.",
      required: true,
    },
    language: {
      type: "string",
      label: "Language (BCP-47)",
      description:
        "Locale tag used to format the date and pick label language (sv → Swedish, otherwise English). E.g. 'sv-SE'.",
      defaultValue: "sv-SE",
    },
    timezone: {
      type: "string",
      label: "Timezone (IANA)",
      description: "IANA timezone for the day boundary. E.g. 'Europe/Stockholm'.",
      defaultValue: "Europe/Stockholm",
    },
    extra_context: {
      type: "string",
      label: "Extra context (markdown)",
      description:
        "Free-form markdown appended to the response. Use for deployment-specific terminology, fiscal year, primary website, or anything else the LLM should always know.",
    },
  },
  setup: {
    kind: "parameter_form",
  },
  materialize(params) {
    const organizationName = String(params.organization_name ?? "");
    const language = String(params.language ?? "sv-SE");
    const timezone = String(params.timezone ?? "Europe/Stockholm");
    const extraRaw = params.extra_context;
    const extraContext =
      typeof extraRaw === "string" && extraRaw.trim().length > 0 ? extraRaw : undefined;
    return [
      {
        kind: "grounding",
        organizationName,
        language,
        timezone,
        extraContext,
        descriptionOverride: { enabled: false, helperGeneration: false },
      },
    ];
  },
});
