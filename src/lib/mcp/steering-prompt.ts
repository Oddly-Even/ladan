/**
 * Assistant steering prompt generator. Turns the set of tool KINDS a grant
 * actually exposes into a copy-paste system prompt that steers a host LLM to USE
 * the tools rather than answer from memory. This is the single most important
 * instruction for a grounded assistant (a capable model left alone answers
 * org-specific questions from its training data and never calls a tool).
 *
 * This is the programmatic, grant-specific version of `docs/consuming-servers.md`:
 * the base block is always emitted, and each modular add-on is appended ONLY when
 * the matching tool kind is present. Mixing in instructions for absent tools
 * wastes context and confuses the model. Keep the wording in sync with
 * that doc.
 *
 * The output drives two surfaces from one source:
 *   - the copy-paste panel on the grant + Eneo surfaces (operator pastes it), and
 *   - the MCP `instructions` field at `initialize` (`src/lib/mcp/server.ts`), so
 *     hosts that read it get the steering with no copy-paste.
 *
 * A third surface — provisioning, which WRITES this block into an assistant the
 * host already owns — passes a `SteeringHost` (see below). Without one the block
 * speaks as if it were the assistant's whole instruction set; that is right for a
 * copy-paste target and wrong for a host that has its own persona, its own
 * knowledge retrieval, and its own tool namespace. Vendor-neutral by design: the
 * builder describes host CAPABILITIES, and each integration (`src/lib/eneo/**`,
 * `src/lib/openwebui/**`) maps its own host onto them.
 *
 * English content (machine/LLM instruction, out of i18n scope, like tool
 * descriptions). The prompt itself tells the model to answer in the user's
 * language, so a Swedish end-user still gets Swedish answers.
 */

import { SESSION_SCOPED_TOOL_KINDS } from "@/lib/mcp/tools/capabilities";

export type SteeringExposureMode = "flat" | "discovery" | "code";

/**
 * What the HOST already provides around this server. Supplied only when the
 * block is written into an assistant the host owns — the block then positions
 * itself as an additional capability layer instead of the assistant's identity.
 */
export type SteeringHost = {
  /** Label the host shows for this server, used to name the tool group. */
  serverLabel?: string;
  /** Prefix the host prepends to this server's tool names (without the `__`). */
  toolNamePrefix?: string;
  /**
   * Knowledge the host holds itself, alongside this server's tools.
   *  - `tools`    — the host exposes its own knowledge tools the model calls
   *  - `injected` — the host packs retrieved passages into the prompt
   *  - `none`     — the host holds no knowledge of its own
   */
  ownKnowledge?: "tools" | "injected" | "none";
  /** Names of the host's own knowledge tools, when it exposes them. */
  ownKnowledgeToolNames?: readonly string[];
  /** Human-readable labels for the host's own knowledge sources. */
  ownKnowledgeLabels?: readonly string[];
  /** The host may hand attachments to tools as fetchable download URLs. */
  fileReferenceUrls?: boolean;
};

export type SteeringPromptInput = {
  /** The tool kinds the grant exposes (e.g. `search_knowledge`, `ask_user`). */
  toolKinds: readonly string[];
  /**
   * How the endpoint surfaces its tools. `discovery` hides the real tools behind
   * `search_tools` / `load_tools`, so the model needs the discovery add-on to
   * know to unlock them. Omit (or `flat`/`code`) when tools are directly visible.
   */
  exposureMode?: SteeringExposureMode;
  /**
   * Organization name for the opening sentence. When omitted, the sentence drops
   * the org clause rather than leaving a placeholder (so the auto-injected
   * `instructions` reads cleanly). Ignored when `host` is set — a host owns its
   * assistant's identity, and we must not overwrite it.
   */
  orgName?: string;
  /**
   * The host this block is being written INTO. Omit for copy-paste and for the
   * MCP `instructions` field: the output is then byte-identical to the
   * host-unaware prompt, so those surfaces never shift under this feature.
   */
  host?: SteeringHost;
};

function baseBlock(orgName: string | undefined, host: SteeringHost | undefined): string {
  // With a host, never open with an identity sentence: this block is appended
  // AFTER the operator's own prompt, so "You are ..." would win on recency and
  // silently replace the assistant's persona. Name the tool group instead.
  const who = host
    ? `These instructions cover the knowledge tools from ${host.serverLabel ? `"${host.serverLabel}"` : "this server"}. ` +
      "They ADD to this assistant's own instructions and persona — they do not replace them, and " +
      "they do not describe what the assistant is."
    : orgName
      ? `You are an assistant for ${orgName}.`
      : "You are a grounded assistant.";
  // A host's own tools may legitimately cover what ours could not; dead-ending at
  // the first empty result would strand the model mid-answer.
  const deadEnd = host
    ? "If the tools return nothing useful, say so plainly instead of inventing facts — after you " +
      "have also tried the other tools that could legitimately cover the question."
    : "If the tools return nothing useful, say so plainly instead of inventing facts.";
  return (
    `${who} Answer the user by USING THE AVAILABLE TOOLS to look things up. Do not rely on your ` +
    "own prior knowledge for questions about specific topics, places, people, documents, or " +
    "services. Call the most relevant tool before answering and base your answer on what it " +
    `returns. ${deadEnd} Only ` +
    "skip tools for pure chit-chat (greetings, thanks). When the user's language differs from the " +
    "source material, answer in the user's language."
  );
}

/**
 * Emitted for every host, whatever it currently holds — the operator can attach
 * the host's own knowledge after we provisioned, and this pushed text does not
 * refresh itself. Phrased conditionally so it costs nothing when the host has
 * no knowledge tools of its own.
 */
const HOST_PRECEDENCE_ADDON =
  "Tool precedence: if this assistant has knowledge tools of its own, those come FIRST for " +
  "anything its own sources could cover, and its own rules for them govern. The tools described " +
  "here are an ADDITIONAL source, not a replacement — reach for them when the question falls " +
  "outside the assistant's own sources, when its own search returned nothing or answered only " +
  "part of the question, or when the task needs a capability only these tools have. Similar names " +
  "do not make two tools the same tool: never substitute one described here for the assistant's " +
  "built-in one.";

/** Concrete form of the precedence rule, when the host told us what it holds. */
function hostKnowledgeBlock(host: SteeringHost): string | null {
  const labels = host.ownKnowledgeLabels ?? [];
  if (host.ownKnowledge === "tools") {
    const tools = host.ownKnowledgeToolNames ?? [];
    const via = tools.length ? `, searchable with ${tools.join(", ")}` : "";
    const list = labels.length ? `: ${labels.join("; ")}` : "";
    return (
      `This assistant already has its own knowledge attached${via}${list}. Search those first, ` +
      "following this assistant's own rules for them, and come here for what they do not cover."
    );
  }
  if (host.ownKnowledge === "injected") {
    return (
      "This assistant may already have passages from its own knowledge sources placed in the " +
      "conversation. Use those when they answer the question; use the tools described here for " +
      "what they do not cover."
    );
  }
  return null;
}

/**
 * Stated once rather than rewriting every add-on's tool names: hosts that proxy
 * a remote server rename its tools (`{prefix}__{tool}`), so the bare names below
 * match nothing literally. One rule is also robust to the host changing how it
 * sanitizes the prefix.
 */
function toolPrefixBlock(prefix: string): string {
  return (
    "Tool names below are written unprefixed. This assistant shows them as " +
    `\`${prefix}__<name>\` — match on the suffix, and never confuse them with a same-named tool ` +
    "from a different server."
  );
}

const GROUNDING_ADDON =
  'If a "get_chat_grounding" tool is available, call it once at the start of the conversation to ' +
  "learn the organization's current date, language, and timezone before answering date- or " +
  "org-sensitive questions.";

const DESCRIBE_SCOPE_ADDON =
  "If the user asks what you can help with, what you know about, or how up to date your knowledge " +
  'is, call the "what_i_can_help_with" tool and present the knowledge spaces in the user\'s ' +
  "language — one short sentence per space plus 2 to 3 of its example questions. Do not invent " +
  "capabilities beyond what the tool returns.";

/**
 * Host variant. "What do you know about?" is a question about the ASSISTANT, and
 * a host with its own knowledge answers it from its own listing. Claiming it
 * outright would have the model present one server's spaces as the assistant's
 * whole scope.
 */
const DESCRIBE_SCOPE_HOST_ADDON =
  '"what_i_can_help_with" describes only what THIS server reaches. When the user asks what you ' +
  "can help with or what you know about, call it, then answer from the assistant's own knowledge " +
  "listing first and add these spaces to it — never present this server's answer as the " +
  "assistant's whole scope. Present each space in the user's language: one short sentence plus 2 " +
  "to 3 of its example questions. Do not invent capabilities beyond what the tool returns.";

const ASK_USER_ADDON =
  'If an "ask_user" tool is available and the request is ambiguous, make ONE call to that tool, ' +
  "supplying 1 to 8 options, instead of asking the question in plain prose. Ask a single question, " +
  "do not repeat the call, and wait for the user's pick before continuing. Only offer options you " +
  "can act on with the available tools and data: before asking the user to choose among entities " +
  "(e.g. which municipality, category, or year), first look up which values actually exist — for a " +
  "dataset, inspect the relevant column's profile for its distinct values — and offer only those. If " +
  "only one value is possible, use it directly without asking. When your options already are the full " +
  "set of values the data supports, set allowOther to false and don't add a catch-all 'other' / " +
  "'different' choice — there is nothing else you could answer. A single option is allowed: present " +
  "just that one (to confirm it) rather than padding the list with a filler choice to reach two.";

const FILES_ADDON =
  "The user may attach files. When they do, ingest each file's URL with the server's ingest tool " +
  'BEFORE answering, then answer questions with the "qa" tool (or "summarize" for a condensed ' +
  "overview) over the returned file ids. Present the citations the tools return. Keep the ingest " +
  "and the follow-up qa/summarize on the SAME server. A file id only works on the server it was " +
  "ingested on.";

/**
 * Host variant. A host that handles attachments itself (inlining their text, or
 * offering its own file-reading tool) must keep the simple cases; routing every
 * attachment through ingest is the clearest way this block "takes over" an
 * assistant. `fileReferenceUrls` names the download-URL path — the thing to hand
 * to an ingest tool when the original bytes are what matter.
 */
function filesHostAddon(fileReferenceUrls: boolean | undefined): string {
  const reference = fileReferenceUrls
    ? "An attachment may come with a download URL alongside (or instead of) its text — that URL is " +
      "what you pass to the ingest tool. "
    : "";
  return (
    `The user may attach files. ${reference}When the file's text is already in the conversation ` +
    "and reading it answers the question, answer from it, and prefer the assistant's own " +
    'file-reading tool when it has one. Use this server\'s ingest tool — then the "qa" tool (or ' +
    '"summarize" for a condensed overview) over the returned file ids — when the file is tabular, ' +
    "is audio, was too large to be inlined, or when you need the citations these tools return. " +
    "Keep the ingest and the follow-up qa/summarize on the SAME server. A file id only works on " +
    "the server it was ingested on."
  );
}

const AUDIO_ADDON =
  'For audio files, call "ingest_audiofiles" with the file URLs, then "transcribe" to start the ' +
  'billed transcription, then "get_transcript" for the transcript (with [mm:ss] timestamps) — ' +
  'pass wait=true to wait for a running transcription — then answer with "qa" or "summarize" ' +
  "over the transcript. Never promise to deliver the transcript later on your own; either wait " +
  "via get_transcript or tell the user to ask again.";

const DATASETS_ADDON =
  "This knowledge base holds tabular datasets (csv/xlsx). They are queryable tables, NOT searchable " +
  'text — they never appear in search results. To answer questions about their contents: call "list_datasets" ' +
  'to get a dataset\'s file_id, then "inspect_dataset" with that file_id to see its columns, then "query_dataset" ' +
  "to run SQL (against the table alias `t`) for the actual values. Do NOT say you lack access to a dataset's " +
  "contents — inspect and query it. Before inviting the user to ask, state what the dataset actually covers: " +
  "its key dimensions and their range (e.g. which municipalities, which metrics, which years), which " +
  "inspect_dataset already reports as each column's `profile` (distinct `values`, or a `min`/`max` range) — " +
  "read it from there instead of firing SELECT DISTINCT / MIN-MAX probe queries. Never ask an " +
  "open-ended question about a dimension — if a dimension has a single value, use it and tell the user the " +
  "dataset only covers that value; if it has several, offer the real values from the data as the choices.";

const RESOURCE_LINK_ADDON =
  "When a tool returns a linked resource (a reusable URI), you can pass that same URI to other " +
  "tools that accept URLs (e.g. to make an already-uploaded file available to a different tool) " +
  "instead of asking the user to upload it again.";

const DISCOVERY_ADDON =
  'Some of this server\'s tools are hidden behind discovery ("search_tools" / "load_tools"). ' +
  'Call "search_tools" with keywords for the CAPABILITY you need (e.g. "search knowledge"), not ' +
  "the content of the user's question — the best matches are activated automatically and can be " +
  'called directly afterwards. "load_tools" activates tools by exact name. If a search matches ' +
  "nothing, the response lists what the server offers — pick from it instead of giving up.";

/**
 * Build the steering prompt for a grant from the tool kinds it exposes. Blocks
 * are joined by a blank line; only the add-ons whose tools are present appear.
 */
export function buildAssistantSteeringPrompt(input: SteeringPromptInput): string {
  const kinds = new Set(input.toolKinds);
  // The whole session-file cluster (plumbing + workbench + audio) shares the
  // ingest→qa/summarize flow the FILES add-on describes.
  const hasFileTools = [...kinds].some((k) => SESSION_SCOPED_TOOL_KINDS.has(k));

  const host = input.host;

  const blocks: string[] = [baseBlock(input.orgName, host)];

  // Precedence leads the add-ons: everything after it is read as describing the
  // additional layer, not the assistant's primary retrieval path.
  if (host) {
    blocks.push(HOST_PRECEDENCE_ADDON);
    const own = hostKnowledgeBlock(host);
    if (own) blocks.push(own);
    if (host.toolNamePrefix) blocks.push(toolPrefixBlock(host.toolNamePrefix));
  }

  if (kinds.has("grounding")) blocks.push(GROUNDING_ADDON);
  if (kinds.has("describe_scope")) {
    blocks.push(host ? DESCRIBE_SCOPE_HOST_ADDON : DESCRIBE_SCOPE_ADDON);
  }
  if (kinds.has("ask_user")) blocks.push(ASK_USER_ADDON);
  if (kinds.has("list_datasets")) blocks.push(DATASETS_ADDON);
  if (hasFileTools) blocks.push(host ? filesHostAddon(host.fileReferenceUrls) : FILES_ADDON);
  if (kinds.has("audio_transcribe")) blocks.push(AUDIO_ADDON);
  // resource_link reuse applies to any server whose tools return reusable URIs.
  // The file-workbench / audio cluster is the clear case.
  if (hasFileTools) blocks.push(RESOURCE_LINK_ADDON);
  if (input.exposureMode === "discovery") blocks.push(DISCOVERY_ADDON);

  return blocks.join("\n\n");
}

/**
 * Markers that fence the Ladan-generated steering block inside a host model's
 * system prompt. They let us add/regenerate ONLY our section when a grant is
 * provisioned to a model the operator already configured — the rest of their
 * prompt is never touched. Stable strings: changing them orphans old sections.
 */
export const LADAN_PROMPT_BEGIN = "===== LADAN KNOWLEDGE TOOLS — auto-generated, do not edit =====";
export const LADAN_PROMPT_END = "===== END LADAN KNOWLEDGE TOOLS =====";

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const LADAN_SECTION_RE = new RegExp(
  `${escapeRegExp(LADAN_PROMPT_BEGIN)}[\\s\\S]*?${escapeRegExp(LADAN_PROMPT_END)}`,
);

/** Wrap a generated steering prompt in the begin/end markers. */
export function wrapLadanSection(generated: string): string {
  return `${LADAN_PROMPT_BEGIN}\n${generated}\n${LADAN_PROMPT_END}`;
}

/**
 * Insert or refresh the Ladan section in an existing system prompt. If the
 * markers are already present, only the fenced region is replaced (operator text
 * around it is preserved); otherwise the section is appended after the existing
 * prompt. An empty existing prompt yields just the section.
 */
export function upsertLadanSection(existing: string, generated: string): string {
  const section = wrapLadanSection(generated);
  if (LADAN_SECTION_RE.test(existing)) return existing.replace(LADAN_SECTION_RE, section);
  const base = existing.trim();
  return base ? `${base}\n\n${section}` : section;
}

/** Strip the Ladan section (and its markers) out of a system prompt, leaving the rest. */
export function removeLadanSection(existing: string): string {
  return existing
    .replace(LADAN_SECTION_RE, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
