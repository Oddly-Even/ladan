/**
 * MCP `prompts` primitive — curated, parameterized retrieval/answer recipes a
 * host surfaces to the user (slash-commands, a prompt picker) and expands into a
 * conversation seed. This is the spec's "skill" mechanism (the deep-agents
 * `SkillsMiddleware` idea, expressed in plain MCP): a named recipe that steers
 * the model to USE this server's tools for a common task, instead of the user
 * re-typing the same instructions.
 *
 * Prompts are DERIVED from the server's effective tool kinds — the same list the
 * steering prompt is built from (`steering-prompt.ts`) — not declared per
 * template. A recipe is offered only when the tools it needs are present, so:
 *   - capability + collection scoping is inherited for free (the tool list is
 *     already filtered by the api_key ceiling in `server.ts`);
 *   - universal endpoints get prompts with no extra wiring;
 *   - a recipe can never reference a tool the grant didn't expose.
 *
 * English-only, like tool descriptions and `.describe()` copy (the i18n "out of
 * scope" rule in CLAUDE.md): these are LLM/host-facing, not operator chrome.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { GetPromptResult } from "@modelcontextprotocol/sdk/types.js";

/** A registerable prompt — mirrors `ToolDefinition`'s `register(server)` shape. */
export type PromptDefinition = {
  name: string;
  title: string;
  description: string;
  register(server: McpServer): void;
};

/** A user-role text message — the conversation seed a prompt expands into. */
function userText(text: string): GetPromptResult["messages"][number] {
  return { role: "user", content: { type: "text", text } };
}

/**
 * A recipe spec. `available` gates the recipe on the server's effective tool
 * kinds; `argsSchema` is a Zod shape of string args (MCP prompt arguments are
 * always strings) whose `.describe()` text surfaces in `prompts/list`.
 */
type PromptSpec = {
  name: string;
  title: string;
  description: string;
  argsSchema: z.ZodRawShape;
  available: (kinds: ReadonlySet<string>) => boolean;
  build: (args: Record<string, string | undefined>, kinds: ReadonlySet<string>) => GetPromptResult;
};

const LANGUAGE_ARG = z
  .string()
  .optional()
  .describe("Answer language (e.g. 'Swedish'). Omit to answer in the user's language.");

function answerLanguageClause(language: string | undefined): string {
  return language?.trim()
    ? `Answer in ${language.trim()}.`
    : "Answer in the same language the question is written in.";
}

const PROMPT_SPECS: PromptSpec[] = [
  {
    name: "grounded_answer",
    title: "Grounded answer",
    description:
      "Answer a question strictly from the knowledge base, with citations — not from prior knowledge.",
    argsSchema: {
      question: z.string().describe("The question to answer from the knowledge base."),
      language: LANGUAGE_ARG,
    },
    available: (k) => k.has("search_knowledge"),
    build: (args, kinds) => {
      const steps = ["Use `search_knowledge` to look up the relevant passages before answering."];
      if (kinds.has("deep_retrieve")) {
        steps.push(
          "If the question is multi-part or comparative, use `deep_retrieve` instead of a single search.",
        );
      }
      if (kinds.has("expand_context")) {
        steps.push(
          "Use `expand_context` on a hit's chunk id to read the surrounding context before quoting it.",
        );
      }
      steps.push(
        "Ground every claim in retrieved sources and cite them. If the sources don't answer the question, say so — do not fall back to prior knowledge.",
      );
      return {
        description: "Answer grounded in the knowledge base",
        messages: [
          userText(
            `${steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}\n\n${answerLanguageClause(
              args.language,
            )}\n\nQuestion: ${args.question ?? ""}`,
          ),
        ],
      };
    },
  },
  {
    name: "research_brief",
    title: "Research brief",
    description:
      "Produce a structured, cited brief on a topic by synthesizing across many sources in the knowledge base.",
    argsSchema: {
      topic: z.string().describe("The topic to research and brief."),
      language: LANGUAGE_ARG,
    },
    // Offered only when a multi-source synthesis tool is available.
    available: (k) => k.has("overview") || k.has("deep_retrieve"),
    build: (args, kinds) => {
      const tool = kinds.has("overview")
        ? "Use `overview` to synthesize a cited picture across the sources."
        : "Use `deep_retrieve` to gather passages across multiple sub-questions, then synthesize them.";
      return {
        description: "Structured, cited research brief",
        messages: [
          userText(
            `Write a structured brief on the topic below.\n` +
              `1. ${tool}\n` +
              `2. Organize the brief with short sections (background, key points, open questions).\n` +
              `3. Cite every factual claim with its source; rely only on retrieved material.\n\n` +
              `${answerLanguageClause(args.language)}\n\nTopic: ${args.topic ?? ""}`,
          ),
        ],
      };
    },
  },
  {
    name: "whats_new",
    title: "What's new",
    description:
      "Summarize what was recently added or changed in the knowledge base, newest first.",
    argsSchema: {
      topic: z
        .string()
        .optional()
        .describe("Optional topic to focus on. Omit for everything recent."),
      language: LANGUAGE_ARG,
    },
    available: (k) => k.has("list_recent_changes"),
    build: (args) => {
      const focus = args.topic?.trim() ? ` Focus on changes related to: ${args.topic.trim()}.` : "";
      return {
        description: "Recent changes digest",
        messages: [
          userText(
            `Call \`list_recent_changes\` to get the documents most recently added or changed, then summarize them newest first with their dates.${focus}\n\n` +
              `${answerLanguageClause(args.language)}`,
          ),
        ],
      };
    },
  },
];

function specToDefinition(spec: PromptSpec, kinds: ReadonlySet<string>): PromptDefinition {
  return {
    name: spec.name,
    title: spec.title,
    description: spec.description,
    register(server: McpServer) {
      server.registerPrompt(
        spec.name,
        { title: spec.title, description: spec.description, argsSchema: spec.argsSchema },
        (args) => spec.build(args as Record<string, string | undefined>, kinds),
      );
    },
  };
}

/**
 * The prompt recipes a server should expose, given its effective tool kinds.
 * Filters the catalog by each spec's `available` predicate so a recipe is only
 * offered when the tools it drives are present on this grant.
 */
export function promptDefsForToolKinds(toolKinds: string[]): PromptDefinition[] {
  const kinds = new Set(toolKinds.filter(Boolean));
  return PROMPT_SPECS.filter((spec) => spec.available(kinds)).map((spec) =>
    specToDefinition(spec, kinds),
  );
}
