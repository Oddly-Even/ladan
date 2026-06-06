/**
 * Curated, localized content Ladan provisions into a paired OpenWebUI instance
 * to surface its retrieval powers to end users who don't know the tool names:
 * slash-command prompt recipes, a turnkey assistant system prompt + starter
 * chips, and an announcement banner.
 *
 * This text is END-USER-FACING inside the org's OpenWebUI, so it is generated in
 * the organization's language — NOT through the next-intl operator catalogs.
 * The org identity (name + language) comes from the code-seeded `grounding` MCP
 * server's parameter values, falling back to the deployment's default locale.
 * (MCP tool descriptions stay English-only per the i18n rules; this is different
 * — it's content shown to the org's chat users.)
 */
import { loadConfig } from "@/lib/config";

export type OrgLanguage = "sv" | "en";

export type OrgContext = { organizationName: string; language: OrgLanguage };

/** A curated slash-command recipe pushed into OpenWebUI's Prompts. */
export type PromptRecipe = { command: string; title: string; content: string };

/** Default id of the turnkey "Knowledge Assistant" model preset Ladan provisions. */
export const DEFAULT_ASSISTANT_MODEL_ID = "ladan-knowledge-assistant";

/** Tag set on the assistant preset so it's filterable in OpenWebUI's model selector. */
export const LADAN_MODEL_TAG = "Ladan";

/** Stable id of the announcement banner Ladan sets in OpenWebUI (reconciled by id). */
export const LADAN_BANNER_ID = "ladan-knowledge-base";

/** Default banner text (Markdown) announcing the connected knowledge base. */
export function defaultBannerContent(language: OrgLanguage, organizationName: string): string {
  const org = organizationName.trim();
  if (language === "en") {
    return org
      ? `🔎 Connected to ${org}'s knowledge base — ask grounded questions and get cited answers.`
      : "🔎 Connected to the organization's knowledge base — ask grounded questions and get cited answers.";
  }
  return org
    ? `🔎 Ansluten till ${org}s kunskapsbas — ställ grundade frågor och få svar med källor.`
    : "🔎 Ansluten till organisationens kunskapsbas — ställ grundade frågor och få svar med källor.";
}

/** Default display name of the turnkey assistant, by language. */
export function defaultAssistantName(language: OrgLanguage, organizationName: string): string {
  const org = organizationName.trim();
  if (language === "en") return org ? `${org} Knowledge Assistant` : "Knowledge Assistant";
  return org ? `${org} kunskapsassistent` : "Kunskapsassistent";
}

/**
 * Resolve the org's name + language from the seeded `grounding` server's params,
 * falling back to the deployment's `MCP_DEFAULT_LOCALE`. A BCP-47 `language`
 * (e.g. "sv-SE") collapses to the two content variants Ladan ships ("sv"/"en").
 */
export async function resolveOrgContext(): Promise<OrgContext> {
  const fallbackLang: OrgLanguage = loadConfig().MCP_DEFAULT_LOCALE === "en" ? "en" : "sv";
  try {
    // Lazy import: a static dependency on mcp-servers would form a module cycle
    // (mcp-servers → templates → ops → defaults) that trips a TDZ at load time.
    const { loadMcpServerBySlug } = await import("@/lib/mcp/mcp-servers");
    const grounding = await loadMcpServerBySlug("grounding");
    const params = grounding?.parameterValues ?? {};
    const name =
      typeof params.organization_name === "string" ? params.organization_name.trim() : "";
    const langTag = typeof params.language === "string" ? params.language : "";
    return {
      organizationName: name,
      language: normalizeLanguage(langTag) ?? fallbackLang,
    };
  } catch {
    return { organizationName: "", language: fallbackLang };
  }
}

function normalizeLanguage(tag: string): OrgLanguage | null {
  const lower = tag.trim().toLowerCase();
  if (lower.startsWith("sv")) return "sv";
  if (lower.startsWith("en")) return "en";
  return null;
}

/**
 * The curated knowledge slash-commands Ladan installs on pairing. Each recipe's
 * body steers the model to the right Ladan tool; `{{var}}` is OpenWebUI's prompt
 * variable syntax (the user fills it in when invoking the command). Commands are
 * stable per language so a re-pair reconciles by `command`.
 */
export function defaultPromptRecipes(language: OrgLanguage): PromptRecipe[] {
  if (language === "en") {
    return [
      {
        command: "/overview",
        title: "Knowledge overview",
        content:
          "Give me an overview of {{topic}}. Use the overview tool to synthesize the most recent and relevant documents in the knowledge base. Group by theme, highlight what has changed, and cite every claim with its source.",
      },
      {
        command: "/research",
        title: "Deep research",
        content:
          "Do a deep analysis of: {{question}}. Use deep_retrieve to gather and weigh evidence from the knowledge base. Present key findings as bullet points, state any uncertainties, and end with source references.",
      },
      {
        command: "/factcheck",
        title: "Fact-check against the knowledge base",
        content:
          "Verify this claim against the knowledge base: {{claim}}. Use search_knowledge, quote the exact passages, and state whether the claim is supported, contradicted, or not covered. Never answer without a source.",
      },
      {
        command: "/eservices",
        title: "Find an e-service",
        content:
          "Find e-services for this need: {{need}}. Use search_eservices and list the services with a link, who they are for, and one line on what they do.",
      },
      {
        command: "/news",
        title: "What's new",
        content:
          "Summarize the latest on {{topic}}. Use search_feeds for recent items from the monitored sources; group by source with the date and a short summary per entry.",
      },
    ];
  }
  return [
    {
      command: "/lägesbild",
      title: "Lägesbild",
      content:
        "Ge en lägesbild om {{ämne}}. Använd verktyget overview för att sammanfatta de senaste och mest relevanta dokumenten i kunskapsbasen. Gruppera per tema, lyft fram förändringar och citera varje påstående med källa.",
    },
    {
      command: "/djupanalys",
      title: "Djupanalys",
      content:
        "Gör en djupanalys av: {{fråga}}. Använd deep_retrieve för att hämta och väga samman underlag ur kunskapsbasen. Redovisa nyckelfynd punktvis, ange osäkerheter och avsluta med källhänvisningar.",
    },
    {
      command: "/källkoll",
      title: "Källkoll",
      content:
        "Verifiera påståendet mot kunskapsbasen: {{påstående}}. Använd search_knowledge, citera exakta passager och ange om påståendet stöds, motsägs eller saknar täckning. Svara aldrig utan källa.",
    },
    {
      command: "/etjänster",
      title: "Hitta en e-tjänst",
      content:
        "Hitta e-tjänster för behovet: {{behov}}. Använd search_eservices och lista tjänsterna med länk, målgrupp och en rad om vad de gör.",
    },
    {
      command: "/omvärld",
      title: "Omvärldsbevakning",
      content:
        "Sammanställ omvärldsbevakning om {{ämne}}. Använd search_feeds för senaste nytt från bevakade källor; gruppera per källa med datum och en kort sammanfattning per post.",
    },
  ];
}

/**
 * System prompt for the turnkey "Knowledge Assistant" preset — teaches the model
 * when to reach for each Ladan tool, to always cite, and never to answer from
 * its own training when the knowledge base can answer. End-user-facing, so it's
 * written in the org's language.
 */
export function defaultAssistantSystemPrompt(
  language: OrgLanguage,
  organizationName: string,
): string {
  const org = organizationName.trim();
  if (language === "en") {
    const who = org ? `${org}'s knowledge base` : "the connected knowledge base";
    return [
      `You are a knowledge assistant for ${org || "this organization"}. Answer from ${who} using the available tools — do not answer from memory when a tool can ground the answer.`,
      "",
      "Choosing a tool:",
      "- search_knowledge — look up specific facts or passages; cite the exact source for every claim.",
      "- deep_retrieve — hard or broad questions that need several passes over the material; use it instead of a single search when one query won't cover the question.",
      "- overview — synthesize a situation picture across many recent, relevant documents.",
      "- search_eservices — find the organization's e-services for a user's need.",
      "- search_feeds — surface the latest items from monitored sources.",
      "",
      "Files: when the user attaches a file, ingest it (the file bridge stages it), then answer with qa/summarize over it.",
      "",
      "Always cite your sources. If the knowledge base doesn't cover the question, say so plainly rather than guessing.",
    ].join("\n");
  }
  const who = org ? `${org}s kunskapsbas` : "den anslutna kunskapsbasen";
  return [
    `Du är en kunskapsassistent för ${org || "organisationen"}. Svara utifrån ${who} med hjälp av de tillgängliga verktygen — svara inte ur minnet när ett verktyg kan grunda svaret.`,
    "",
    "Välj verktyg:",
    "- search_knowledge — slå upp specifika fakta eller passager; citera exakt källa för varje påstående.",
    "- deep_retrieve — svåra eller breda frågor som kräver flera sökningar; använd den i stället för en enkel sökning när en fråga inte räcker.",
    "- overview — sammanställ en lägesbild över flera aktuella, relevanta dokument.",
    "- search_eservices — hitta organisationens e-tjänster utifrån användarens behov.",
    "- search_feeds — lyft fram det senaste från bevakade källor.",
    "",
    "Filer: när användaren bifogar en fil, läs in den (filbryggan förbereder den) och svara sedan med qa/summarize över den.",
    "",
    "Ange alltid dina källor. Om kunskapsbasen inte täcker frågan, säg det rakt ut i stället för att gissa.",
  ].join("\n");
}

/**
 * Starter chips for the assistant's empty chat screen (org language). OpenWebUI
 * sends the chip text VERBATIM as the first message, so these are self-contained
 * openers that stand on their own — unlike the slash-command recipes, which are
 * templated with `{{variables}}` the user fills in. Avoid capability-description
 * chips ("do a deep analysis of a question"): sent as-is they lack a topic and
 * the model just asks for one.
 */
export function defaultSuggestionPrompts(language: OrgLanguage): string[] {
  if (language === "en") {
    return [
      "What can you help me with?",
      "Give me an overview of what's in the knowledge base.",
      "What's new recently?",
      "What e-services are available and what are they for?",
    ];
  }
  return [
    "Vad kan du hjälpa mig med?",
    "Ge mig en översikt av vad som finns i kunskapsbasen.",
    "Vad är nytt den senaste tiden?",
    "Vilka e-tjänster finns och vad används de till?",
  ];
}
