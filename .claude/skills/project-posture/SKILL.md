---
name: project-posture
description: Use whenever adding new code, schemas, env vars, OTel attributes, route paths, or MCP features anywhere in the repo. Captures the two project-wide invariants — Ladan is vendor-neutral (Eneo is one consumer, not a special case in code) and every MCP surface follows the MCP spec without proprietary extensions.
---

# Project posture

Two non-negotiables that touch every file:

1. **Ladan stands on its own.** Eneo is the first and most important consumer, but Ladan is a generic MCP-fronted knowledge server. No `if (host === "eneo")` branches. No Eneo-shaped schemas. No env vars named after Eneo. Any other host with a compliant MCP client must be a working caller out of the box.
2. **MCP features are MCP-spec compliant.** No proprietary JSON-RPC methods, no side-channel HTTP endpoints inside `/mcp/[slug]/`, no SDK forks. If the spec doesn't cover what you need, it's an upstream issue in `@modelcontextprotocol/sdk` or a change to the spec — not a Ladan extension.

These two invariants are the same principle: stand on open standards, not on Eneo-specific glue.

---

## Vendor neutrality — what's OK, what's not

### OK (do this)

- Naming Eneo as an **example consumer** in comments: `// hosts without file storage (e.g. eneo) POST bytes here`. Illustrates the kind of caller without coupling code to it.
- Using Eneo as the **first integration target** when shaping a new endpoint — as long as the shape generalizes (api_key bearer, JSON over HTTP, MCP-spec transport).
- Operator-facing copy referencing Eneo when it's literally an example placeholder (`"Eneo production"` in a name field is fine; "this only works for Eneo customers" is not).

### Not OK (don't do this)

- **Branding-shaped data namespaces.** The existing `eneo.*` OTel attribute namespace stamped in `src/lib/usage/recorder.ts` is a known leak — new attribute keys should use `ladan.*` (or, better, a generic key under `gen_ai.*` / `mcp.*` if a standard already exists). Do not add more `eneo.*` keys.
- **Hardcoded Eneo URLs, slugs, or domain assumptions.** All external endpoints come from env (`PUBLIC_BASE_URL`, `OAUTH_*`, IdP discovery). If you find yourself typing `eneo` into a config default, stop.
- **Eneo-specific code paths.** No `if (config.client === "eneo")`, no feature-flag named after a customer. Generalize the behavior or make it configurable.
- **Operator UI strings that confuse Ladan with Eneo.** Several existing strings in `src/messages/*.json` say things like "eneo does not convert between currencies" when the actual subject is *Ladan*. When touching those strings, fix the subject (or at least don't extend the confusion).
- **Schemas / DB columns named for Eneo concepts.** `chat_session`, `tenant_id` — anything that assumes a specific consumer's domain model. Ladan owns collections, sources, MCP servers, api_keys; Eneo owns chats and users.

### The integration plan (`.claude/plans/integration-with-eneo.md`) is scaffolding, not contract

It explains *how* Eneo will adopt Ladan. It does not authorize Eneo-shaped code inside Ladan. If a plan phase asks for something only Eneo would use, push back and generalize.

---

## MCP protocol compliance

### The spec is authoritative

- Spec: https://modelcontextprotocol.io/specification
- SDK: `@modelcontextprotocol/sdk` (already a dependency at the latest stable major).
- When the spec and intuition disagree, the spec wins. When the SDK and intuition disagree, file an upstream issue.

### Things that are spec, not Ladan invention

- **Transport** — Streamable HTTP via `WebStandardStreamableHTTPServerTransport`. Both stateful (hot session, `Mcp-Session-Id` from `sessionIdGenerator`) and stateless reconstitute paths are spec-allowed. Do not hand-roll a transport.
- **Headers** — `Mcp-Session-Id`, `Mcp-Protocol-Version`, `Last-Event-ID`. CORS exposes them so browser MCP clients work. See `src/lib/mcp/cors.ts`.
- **JSON-RPC errors** — Use `mcpJsonError(status, { error })` for transport-level failures (auth, bad session id) and the SDK's `McpError`/`ErrorCode` for protocol-level (invalid params, method not found). Never invent error envelopes.
- **Tool definitions** — Register via the SDK's `tool()` builder with a zod input schema. Output is the SDK's `content[]` block array (text / resource / image), never a free-form JSON shape.
- **Auth** — OAuth 2.1 with `WWW-Authenticate` per RFC, plus Protected Resource Metadata at `/.well-known/oauth-protected-resource/...` (we expose this under `/api/oauth-protected-resource`). The `httpStatusForCode()` mapping in `src/lib/auth/oauth/types.ts` follows the spec: 401 for "can't authenticate", 403 only for `insufficient_scope`.
- **Tool output budget** — Most MCP clients cap tool output around tens of kilobytes. `search-knowledge-meta` already accounts for this. New tools should bound output explicitly and document the limit.

### Things you can't do inside `/mcp/[slug]/**`

- Add a non-streamable-HTTP endpoint. The slug owns the MCP protocol surface — non-protocol endpoints go under `/api/**` instead.
- Smuggle data through custom headers. Anything the client needs round-trips through JSON-RPC method args or `Mcp-Session-Id`.
- Skip session lifecycle. The reconstitute path is a real protocol-allowed mode; the hot-session path is too. Adding a third "we'll just remember it differently" path is not.
- Trust the SDK to validate things it doesn't. We re-check bearer-vs-session-server matching every request so an attacker can't hijack a session id from server A and replay it against server B.

### Tool descriptions are LLM-facing — write them for the LLM

- Tool name + description + input-schema `.describe()` are read by the **LLM**, not the operator. Plain English, no Swedish.
- Out of i18n scope (`src/lib/mcp/**`, `src/mcp-templates/**`) for exactly this reason.
- Tell the LLM the contract: what the tool does, when to use it, when not to use it, what's in the response. Don't make it guess.

### When a feature seems to need a Ladan-specific extension

It usually doesn't.

- "MCP needs to know X about Ladan" → put X in the tool's input schema or response.
- "MCP clients need a custom header" → they almost never do. The SDK clients won't send it.
- "We need a side-channel to fetch Y" → expose Y as an MCP **resource** (via `resources/read`) or a separate `/api/**` endpoint with its own bearer.

If you're convinced an extension is genuinely needed, write it down, surface it to a human reviewer, and look for an upstream issue in `modelcontextprotocol/specification` covering the gap.
