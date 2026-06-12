/**
 * The consolidated default recipe catalog — the single source replacing both the
 * OpenWebUI `defaultPromptRecipes` and the MCP `PROMPT_SPECS`. Each recipe is
 * bilingual (sv/en) and ANY-OF tool-gated, so it is only offered when the
 * integration's grant actually exposes a backing tool.
 *
 * Authoring: write the instruction in `body` with `{{var}}` placeholders. Those
 * placeholders become MCP prompt arguments and OpenWebUI prompt variables — see
 * `args.ts`. Keep `command` stable per language (re-pair reconciles by command).
 */
import type { Recipe } from "./types";

/**
 * The tool kinds a recipe may gate on (the options the `/prompts` editor offers
 * for `requiresTools`). The retrieval surfaces a recipe can sensibly steer.
 */
export const RECIPE_GATE_TOOL_KINDS = [
  "describe_scope",
  "search_knowledge",
  "deep_retrieve",
  "deep_research",
  "overview",
  "expand_context",
  "browse_documents",
  "get_document",
  "get_lineage",
  "list_recent_changes",
  "search_feeds",
  "search_eservices",
] as const;

export const RECIPE_DEFAULTS: Recipe[] = [
  {
    // The discovery / first-run recipe — the front door for new users. The
    // live scope (spaces, freshness, example questions) comes from the tool
    // at call time, so the body stays static like every other recipe.
    id: "discover",
    requiresTools: ["describe_scope"],
    title: { en: "What can you help me with?", sv: "Vad kan du hjälpa mig med?" },
    command: { en: "/start", sv: "/kom-igång" },
    body: {
      en: "Call what_i_can_help_with and present, in my language, what you can help with: each knowledge space in one plain sentence, how fresh its content is, and 2-3 example questions I could try. End by inviting me to just ask in my own words.",
      sv: "Anropa what_i_can_help_with och presentera, på mitt språk, vad du kan hjälpa till med: varje kunskapsyta i en enkel mening, hur aktuellt innehållet är och 2-3 exempelfrågor jag kan prova. Avsluta med att bjuda in mig att fråga med egna ord.",
    },
  },
  {
    id: "overview",
    requiresTools: ["overview"],
    title: { en: "Knowledge overview", sv: "Lägesbild" },
    command: { en: "/overview", sv: "/lägesbild" },
    body: {
      en: "Give me an overview of {{topic}}. Use the overview tool to synthesize the most recent and relevant documents in the knowledge base. Group by theme, highlight what has changed, and cite every claim with its source.",
      sv: "Ge en lägesbild om {{ämne}}. Använd verktyget overview för att sammanfatta de senaste och mest relevanta dokumenten i kunskapsbasen. Gruppera per tema, lyft fram förändringar och citera varje påstående med källa.",
    },
  },
  {
    id: "research",
    requiresTools: ["deep_research", "deep_retrieve", "overview"],
    title: { en: "Deep research", sv: "Djupanalys" },
    command: { en: "/research", sv: "/djupanalys" },
    body: {
      en: "Do a structured deep analysis of: {{question}}. Use the research tool (or deep_retrieve) to gather and weigh evidence across the knowledge base. Present key findings as short sections with bullet points, state any uncertainties, and end with source references.",
      sv: "Gör en strukturerad djupanalys av: {{fråga}}. Använd verktyget research (eller deep_retrieve) för att hämta och väga samman underlag ur kunskapsbasen. Redovisa nyckelfynd i korta avsnitt med punktlistor, ange osäkerheter och avsluta med källhänvisningar.",
    },
  },
  {
    id: "grounded_answer",
    requiresTools: ["search_knowledge"],
    title: { en: "Grounded answer", sv: "Grundat svar" },
    command: { en: "/answer", sv: "/svar" },
    body: {
      en: "Answer this strictly from the knowledge base, with citations: {{question}}. Use search_knowledge to look things up; never answer from prior knowledge — if the sources don't cover it, say so.",
      sv: "Svara enbart utifrån kunskapsbasen, med källor: {{fråga}}. Använd search_knowledge för att slå upp uppgifter; svara aldrig utifrån egen kunskap — säg ifrån om källorna inte täcker frågan.",
    },
  },
  {
    id: "factcheck",
    requiresTools: ["search_knowledge"],
    title: { en: "Fact-check against the knowledge base", sv: "Källkoll" },
    command: { en: "/factcheck", sv: "/källkoll" },
    body: {
      en: "Verify this claim against the knowledge base: {{claim}}. Use search_knowledge, quote the exact passages, and state whether the claim is supported, contradicted, or not covered. Never answer without a source.",
      sv: "Verifiera påståendet mot kunskapsbasen: {{påstående}}. Använd search_knowledge, citera exakta passager och ange om påståendet stöds, motsägs eller saknar täckning. Svara aldrig utan källa.",
    },
  },
  {
    id: "eservices",
    requiresTools: ["search_eservices"],
    title: { en: "Find an e-service", sv: "Hitta en e-tjänst" },
    command: { en: "/eservices", sv: "/etjänster" },
    body: {
      en: "Find e-services for this need: {{need}}. Use search_eservices and list the services with a link, who they are for, and one line on what they do.",
      sv: "Hitta e-tjänster för detta behov: {{behov}}. Använd search_eservices och lista tjänsterna med länk, vem de är till för och en rad om vad de gör.",
    },
  },
  {
    id: "whats_new",
    requiresTools: ["list_recent_changes", "search_feeds"],
    title: { en: "What's new", sv: "Omvärldsbevakning" },
    command: { en: "/news", sv: "/omvärld" },
    body: {
      en: "Summarize the latest on {{topic}}. Use list_recent_changes (or search_feeds) for recent items; group by source with the date and a short summary per entry.",
      sv: "Sammanfatta det senaste om {{ämne}}. Använd list_recent_changes (eller search_feeds) för nya poster; gruppera per källa med datum och en kort sammanfattning per post.",
    },
  },
];
