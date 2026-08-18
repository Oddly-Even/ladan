# Consuming Ladan MCP servers

This page is for anyone wiring a Ladan service channel (`/mcp/runtime/{channelRef}`, the URL a published service reveals) into their **own** LLM chat client: Claude Desktop, Cursor, a custom assistant, or an upstream product that proxies a Ladan instance. It gives you a copy-pasteable **system prompt** for the model that drives the host, plus the handful of behaviors that live in host code rather than the prompt.

For what a channel exposes, see [Runtime endpoints](./runtime-endpoint.md). For authentication, see [Integrations and authentication model](./integrations.md) and [OAuth setup](./oauth.md).

## The one principle

A Ladan server is a **retrieval and tooling backend**, not a personality. Its tools look things up in one organization's own knowledge and services. So the single most important instruction for the consuming model is: **use the tools, don't answer from memory.** A capable model left to its own devices will happily answer org-specific questions from its training data and never call a tool. That is exactly the wrong behavior for a grounded assistant. The prompt below fixes that. Every MCP consumer supplies its own.

The prompt is necessary but not sufficient: a few behaviors (declaring the `elicitation` capability, routing `resource_link` blocks, echoing the session id) are host-code responsibilities, covered in [Beyond the prompt](#beyond-the-prompt-client-responsibilities) at the end.

This is the same prompt the in-app **chat preview** uses to drive a real server (`src/app/api/mcp-playground/chat/route.ts`). The snippets here are the generalized, copy-paste version of it.

**You usually don't have to assemble this by hand.** Ladan generates the same base prompt + the applicable add-ons automatically from the grant's resolved tool list (`src/lib/mcp/steering-prompt.ts`, injected in `src/lib/mcp/server.ts`) and delivers it three ways:

- **The MCP `instructions` field at `initialize`.** A host that folds `instructions` into its system prompt gets the per-grant steering for free, reflecting the connect-time exposure (a discovery connection gains the discovery add-on, and a code-mode connection prepends a names-only tool index before the steering).
- **Provisioning writes it into managed targets.** Publishing a service to Eneo or OpenWebUI installs the generated block (fenced by markers, so operator-authored prompt text around it survives regeneration) into the assistant / model preset. An Eneo publication without a targeted assistant writes nothing, because there is no assistant to write into. The OpenWebUI create-model branch previews the block in the dialog before it lands. The Eneo branch does not.
- **The `get_grant_steering_prompt` management op** returns the host-agnostic text for a grant + exposure, for hosts whose prompt you compose by hand. It is not the host-tailored variant provisioning writes into an Eneo assistant (see below), and it needs a registered completion model.

Use the manual add-ons below when your host ignores `instructions` and you're composing the prompt yourself, or to understand what each generated block does.

## Base prompt (always paste)

Start with this. It works for any Ladan server. Paste it into your host's system prompt and replace the bracketed bits with your context.

```text
You are an assistant for [organization]. Answer the user by USING THE AVAILABLE TOOLS to
look things up. Do not rely on your own prior knowledge for questions about specific
topics, places, people, documents, or services. Call the most relevant tool before
answering and base your answer on what it returns. If the tools return nothing useful, say
so plainly instead of inventing facts. Only skip tools for pure chit-chat (greetings,
thanks). When the user's language differs from the source material, answer in the user's
language.

If a "get_chat_grounding" tool is available, call it once at the start of the conversation
to learn the organization's current date, language, and timezone before answering
date- or org-sensitive questions.
```

The base prompt assumes the model sees the real tools directly. If you are connecting through **progressive discovery** (a `?tools=discovery` channel URL, or the management mount's default), also paste the [discovery add-on](#add-on-progressive-discovery). Otherwise the model only sees `search_tools` / `load_tools` and won't know to load the rest.

## Modular add-ons

Paste an add-on **only if your server exposes that capability**. Mixing in instructions for tools that aren't present wastes context and confuses the model.

### Add-on: self-description (`describe_scope`)

Paste for any knowledge server (the `what_i_can_help_with` tool is always present there).

```text
If the user asks what you can help with, what you know about, or how up to date your
knowledge is, call the "what_i_can_help_with" tool and present the knowledge spaces in the
user's language — one short sentence per space plus 2 to 3 of its example questions. Do not
invent capabilities beyond what the tool returns.
```

This is the discovery front door for end users: the tool returns the operator-authored audience description and example questions per knowledge space (edited on the collection page), plus live stats. Pair it with the `/start` recipe ([MCP prompts](./mcp-prompts.md)) so new users have a one-click way in.

### Add-on: ask the user (`ask_user`)

Paste for any channel. `ask_user` is always emitted (capability-exempt), there is no toggle.

```text
If an "ask_user" tool is available and the request is ambiguous, make ONE call to that
tool, supplying 1 to 8 options, instead of asking the question in plain prose. Ask a single
question, do not repeat the call, and wait for the user's pick before continuing. Only offer
options you can act on with the available tools and data: before asking the user to choose
among entities (e.g. which municipality, category, or year), first look up which values
actually exist — for a dataset, inspect the relevant column's profile for its distinct values
— and offer only those. If only one value is possible, use it directly without asking. When
your options already are the full set of values the data supports, set allowOther to false and
don't add a catch-all "other" / "different" choice — there is nothing else you could answer. A
single option is allowed: present just that one to confirm it rather than padding the list to two.
```

To render this as a **native form**, your host must declare the `elicitation` capability at `initialize` and run the connection in SSE response mode. Otherwise the question degrades gracefully to an MCP Apps card or a plain-text option list. See [The `ask_user` tool](./runtime-endpoint.md#the-ask_user-tool) for the three rendering surfaces and the HTTP transport note.

### Add-on: datasets (`list_datasets` / `query_dataset`)

Paste when the server exposes the collection dataset tools.

```text
This knowledge base holds tabular datasets (csv/xlsx). They are queryable tables, NOT
searchable text — they never appear in search results. To answer questions about their
contents: call "list_datasets" to get a dataset's file_id, then "inspect_dataset" with that
file_id to see its columns, then "query_dataset" to run SQL (against the table alias `t`) for
the actual values. Do NOT say you lack access to a dataset's contents — inspect and query it.
Before inviting the user to ask, state what the dataset actually covers: its key dimensions
and their range (e.g. which municipalities, which metrics, which years), which inspect_dataset
already reports as each column's `profile` (distinct `values`, or a `min`/`max` range) — read
it from there instead of firing SELECT DISTINCT / MIN-MAX probe queries. Never ask an
open-ended question about a dimension — if a dimension has a single value, use it and tell the
user the dataset only covers that value; if it has several, offer the real values from the data
as the choices.
```

See [File uploads and file-workbench](./file-workbench.md).

### Add-on: files (`file-workbench`)

Paste when the server exposes `ingest_urls`, `qa`, and `summarize`.

```text
The user may attach files. When they do, ingest each file's URL with the server's ingest
tool BEFORE answering, then answer questions with the "qa" tool (or "summarize" for a
condensed overview) over the returned file ids. Present the citations the tools return.
Keep the ingest and the follow-up qa/summarize on the SAME server. A file id only works
on the server it was ingested on.
```

Your host uploads attachment bytes to the staging tier (`POST /api/uploads`) and hands the resulting temp URL to the model. The model ingests it server-side. The host never ingests. See [File uploads and file-workbench](./file-workbench.md). When you wire **two or more upload-capable channels** into one client, Ladan auto-scopes each channel's ingest/qa descriptions so the model tells them apart. See [Tool descriptions carry their scope](./runtime-endpoint.md#tool-descriptions-carry-their-scope).

**If your host handles attachments itself** (it inlines their extracted text, or offers its own file-reading tool), narrow this add-on instead of pasting it as-is: routing every attachment through ingest overrides handling the host already does well. Use the ingest path when the file is tabular, is audio, was too large to be inlined, or when you want the tools' citations — and answer from the inlined text otherwise. When the host also surfaces a **download URL** per attachment, that URL is what you pass to the ingest tool. Ladan emits this narrowed wording automatically when it provisions into such a host.

### Add-on: audio

Paste when the channel serves the `audio` capability bundle.

```text
For audio files, call "ingest_urls" with the file URLs, then "transcribe" to start the
billed transcription, then "get_transcript" for the transcript (with [mm:ss] timestamps) —
pass wait=true to wait for a running transcription — then answer with "qa" or "summarize"
over the transcript. Never promise to deliver the transcript later on your own; either wait
via get_transcript or tell the user to ask again.
```

See [Audio transcription](./audio-transcription.md).

### Add-on: reusing files across tools (`resource_link`)

Paste for any server whose tools return files or images (file-workbench, audio, knowledge with figures).

```text
When a tool returns a linked resource (a reusable URI), you can pass that same URI to other
tools that accept URLs (e.g. to make an already-uploaded file available to a different
tool) instead of asking the user to upload it again.
```

The URI is the contract: any host holding the server's bearer routes a `resource_link` to another tool, or even to a different Ladan server. See [Reusing one file across servers](./file-workbench.md#reusing-one-file-across-servers).

### Add-on: coexisting with the host's own knowledge

Paste when the host you are pasting into **retrieves knowledge of its own** alongside the Ladan server: it has its own attached collections, its own search tool, or it packs retrieved passages into the prompt for you. Without this, two retrieval paths compete for the same questions, and the base prompt's "call the most relevant tool" gives the model no way to choose.

```text
These instructions cover the knowledge tools from "[server label]". They ADD to this
assistant's own instructions and persona — they do not replace them, and they do not
describe what the assistant is.

Tool precedence: if this assistant has knowledge tools of its own, those come FIRST for
anything its own sources could cover, and its own rules for them govern. The tools
described here are an ADDITIONAL source, not a replacement — reach for them when the
question falls outside the assistant's own sources, when its own search returned nothing or
answered only part of the question, or when the task needs a capability only these tools
have. Similar names do not make two tools the same tool: never substitute one described
here for the assistant's built-in one.
```

Two adjustments go with it:

- **Drop the identity sentence** from the [base prompt](#base-prompt-always-paste). `You are an assistant for [organization]` overwrites a persona the host already set, especially when this block lands after the host's own prompt and wins on recency. Keep the rest of the base prompt — the grounding instruction is still the point.
- **Replace the dead-end clause.** "If the tools return nothing useful, say so plainly instead of inventing facts" becomes "…instead of inventing facts — after you have also tried the other tools that could legitimately cover the question", so an empty result routes the model on rather than ending the answer.

If the host **renames** the server's tools (many proxying hosts prefix them, e.g. `myserver__search_knowledge`), state that once rather than rewriting every add-on:

```text
Tool names below are written unprefixed. This assistant shows them as
`[prefix]__<name>` — match on the suffix, and never confuse them with a same-named tool
from a different server.
```

Ladan generates all of this for you when it **provisions** into such a host, because it can read what that host holds. Eneo is the worked example: see [Coexisting with Eneo's own knowledge](./eneo.md#coexisting-with-eneos-own-knowledge). `Source:` [`src/lib/mcp/steering-prompt.ts`](../src/lib/mcp/steering-prompt.ts).

### Add-on: progressive discovery

Paste when connecting through **progressive discovery** (a `?tools=discovery` channel URL, or the management mount's default), where `tools/list` starts with only `search_tools`, `load_tools`, and any pinned tools.

```text
Some of this server's tools are hidden behind discovery ("search_tools" / "load_tools").
Call "search_tools" with keywords for the CAPABILITY you need (e.g. "search knowledge"),
not the content of the user's question — the best matches are activated automatically and
can be called directly afterwards. "load_tools" activates tools by exact name. If a search
matches nothing, the response lists what the server offers — pick from it instead of
giving up.
```

See [Tool exposure](./runtime-endpoint.md#tool-exposure-tools).

## Beyond the prompt: client responsibilities

Some behaviors can't live in the system prompt because they are host-code, not model instructions:

- **Declare the `elicitation` capability** at `initialize` if you want native `ask_user` forms. Without it, `ask_user` falls back to an Apps card or a text option list, and the model still proceeds, though the user experience is poorer.
- **Render and route `resource_link` content blocks**, not just text blocks. Pull the `uri` / `name` / `mimeType` out of tool results and (a) surface them to the user and (b) keep them available so the model can hand them to another tool.
- **Echo `Mcp-Session-Id` on every request.** Capture the session id from the `initialize` response header and send it back on all subsequent calls (the loaded-tools set under discovery is keyed to it). Uploaded files no longer depend on the protocol session: file tools return a `workspace_id` handle (`ws_…`) and accept it back as an ordinary argument — pass it on every file tool call so files stay reachable even across fresh connections. See [File workbench](./file-workbench.md).
- **Optionally handle `notifications/progress`.** Long-running tools like `deep_retrieve` emit best-effort progress notifications keyed by `progressToken`. Display them if you can, but never depend on them for correctness, since some transports drop them.
- **Authenticate per the channel's `credential_mode`.** An `api_key` channel takes exactly the channel's own bearer — a valid bearer for any other grant gets the same `invalid_token` a garbage token gets. An `enterprise_oauth` channel takes per-user tokens minted by Ladan's embedded authorization server. A `none` channel needs no credential. The `/mcp/{slug}` system mounts take any mcp-surface grant bearer. Operator sessions are never valid on any MCP surface. See [Access model](./access-model.md) and [Runtime endpoints](./runtime-endpoint.md#auth-modes).

Source: `src/app/api/mcp-playground/chat/route.ts` (the reference host prompt), `src/lib/mcp/tools/ask-user.ts`, `src/lib/mcp/tools/session-files/` + `src/lib/mcp/tools/file-workbench/` + `src/lib/mcp/tools/audio/`, `src/lib/mcp/discovery.ts`.
