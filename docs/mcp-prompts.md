# MCP prompts (curated recipes)

Ladan exposes the MCP **`prompts`** primitive — named, parameterized recipes a host
surfaces to the user (a slash-command menu, a prompt picker) and expands into a
conversation seed. They are the spec-compliant way to ship "skills": a reusable
instruction that steers the model to USE this server's tools for a common task, so a
user doesn't re-type the same prompt every time.

Prompts complement the per-grant [steering prompt](consuming-servers.md): the steering
prompt is the always-on instruction injected into the MCP `instructions` field; a prompt
is an _invokable, named_ recipe the user picks on demand.

`Source: src/lib/mcp/prompts.ts`, registered in `src/lib/mcp/server.ts`.

## How prompts are chosen

Prompts are **derived from a server's effective tool kinds** — the same capability- and
collection-filtered tool list everything else on the endpoint is built from — not
declared per template. A recipe is offered only when the tools it drives are present, so:

- **Capability + collection scoping is inherited for free.** A grant scoped to exclude
  the `knowledge` bundle never sees `search_knowledge` in its tool list, so the
  `grounded_answer` recipe is never offered to it.
- **Universal endpoints get prompts with no extra wiring** — they expose the tools, so
  they expose the matching recipes.
- **A recipe can never reference a tool the grant didn't expose.**

A server that exposes no qualifying tool advertises no `prompts` capability at all. The
REST/OpenAPI projection (the OpenWebUI tool-server adapter) carries no prompts — the
primitive is MCP-only.

## The recipes

| Prompt            | Offered when the server exposes…  | Arguments               | What it does                                                                                                                                                            |
| ----------------- | --------------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `grounded_answer` | `search_knowledge`                | `question`, `language?` | Answer strictly from the knowledge base with citations — never from prior knowledge. Folds in `deep_retrieve` / `expand_context` guidance when those tools are present. |
| `research_brief`  | `overview` **or** `deep_retrieve` | `topic`, `language?`    | A structured, cited brief synthesized across many sources (prefers `overview` when available).                                                                          |
| `whats_new`       | `list_recent_changes`             | `topic?`, `language?`   | Summarize recently added/changed documents, newest first, optionally focused on a topic.                                                                                |

The optional `language` argument fixes the answer language; omit it and the recipe tells
the model to answer in the user's language. Recipe copy is English-only (LLM/host-facing,
like tool descriptions — see the i18n scope rules in `CLAUDE.md`).

## Adding a recipe

Add a `PromptSpec` to `PROMPT_SPECS` in `src/lib/mcp/prompts.ts`:

- `available(kinds)` — the predicate over the server's effective tool kinds that gates the
  recipe (e.g. `(k) => k.has("search_knowledge")`).
- `argsSchema` — a Zod shape of **string** arguments (MCP prompt args are always strings);
  each `.describe(...)` surfaces in `prompts/list`.
- `build(args, kinds)` — returns the `GetPromptResult` messages, branching on `kinds` to
  fold in guidance for whatever related tools the grant also exposes.

No template or registry wiring is needed — `promptDefsForToolKinds()` picks it up for every
server (template-backed and universal) whose tools satisfy the predicate.
