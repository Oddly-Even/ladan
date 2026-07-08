# Completion endpoints (quickstart chat)

A completion endpoint is an operator-published inference surface: a completion
model plus a **grant** that scopes the knowledge the chat reaches. An external
site calls it for a grounded chat without holding any Ladan credential. Manage
them under _Administration → Chat endpoints_ or via the management MCP
ops (`list/create/update/delete_completion_endpoint`).

This is Ladan's one first-party chat surface, and it is deliberately narrow.
Ladan is a knowledge backend, not a chat platform: the completion endpoint
delegates synthesis to the operator's own model, exposes only the same
grant-scoped read-only retrieval tools the wire uses, and ships no client. It
exists so an organization can stand up a grounded chat over its knowledge before
(or instead of) wiring a full downstream platform. When you want a real product
surface (assistants, memory, multi-user, governance), graduate to
[Eneo](eneo.md) or [OpenWebUI](openwebui.md) and provision a grant there. Ladan
ships the stream; you ship the UI.

## One scoping mechanism

The endpoint owns an ordinary Access grant carrying the exclusive `chat`
surface. The grant's collection ceiling and capability ceiling define what the
chat's model gets, exactly like any other consumer in the
[access model](access-model.md):

- **Knowledge spaces**: the collection ceiling. Empty ⇒ all collections.
- **Abilities**: the capability ceiling (retrieval bundles only). The
  privileged `management` / `openwebui_admin` capabilities are rejected: a
  public chat never carries a control plane.

The grant's bearer is minted and discarded. Every wire gate rejects the `chat`
surface, so the grant is pure scope. It appears on the Deliveries page (origin
`completion-endpoint`, grouped under the endpoint's name) as a read-only row
that links back to the endpoint. Create/rename/re-scope/delete of the endpoint
keep the grant in lockstep.

## How the chat builds its tools

At chat time the runner opens ONE grant-scoped, read-only in-process MCP
connection over a **virtual tool surface** built straight from the grant: no
`mcp_server` row sits behind it. The surface spans the ceiling's collections
(every collection when the ceiling is empty), and the grant's collection +
capability ceiling clamps it through the same per-request build the wire
uses. A ceiling spanning several embedding models still yields a single
`search_knowledge`: search groups the collections by model at query time and
fuses the rankings.

## Models live on the endpoint

Model selection is endpoint configuration, never grant configuration — the
grant only scopes which knowledge is reachable. Three columns on the endpoint
row:

| Column                     | Meaning                                                                                                                                                                                                             |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `completion_model_id`      | Required. The chat's synthesis model — the one that writes the streamed answer.                                                                                                                                     |
| `tool_completion_model_id` | Optional. Synthesis model for the gated tools (`qa`, `summarize`, `deep_retrieve`, `overview`, `deep_research`). Null ⇒ same as the chat model. Lets a cheap model do tool synthesis under a stronger answer model. |
| `transcription_model_id`   | Optional. Transcription model for the audio tools. Null ⇒ deployment default. Pinning one also surfaces the audio tools on a deployment with no default registered.                                                 |

## Wire surface

| Route                                  | Purpose                                                |
| -------------------------------------- | ------------------------------------------------------ |
| `POST /api/public-chat/{slug}/session` | Mints a short-lived session token (default TTL 900 s). |
| `POST /api/public-chat/{slug}/chat`    | Streams the grounded chat. Bearer = the session token. |

Access is public-by-slug, gated by per-IP and per-session rate limits plus an
optional Cloudflare Turnstile check:

| Setting                  | Default | Meaning                                  |
| ------------------------ | ------- | ---------------------------------------- |
| `sessionTtlSeconds`      | 900     | Session-token lifetime.                  |
| `rateLimitPerIp`         | 20      | Sessions per IP per window.              |
| `rateLimitWindowSeconds` | 3600    | The IP-rate window.                      |
| `chatMaxPerSession`      | 30      | Chat turns per session token.            |
| `turnstileEnabled`       | false   | Require a Turnstile check on token mint. |

## Consuming the stream

Ladan exposes a grounded-completion stream, not a rendered widget. A consumer
mints a session, then drives the chat and renders the answer itself. Two calls:

1. `POST /api/public-chat/{slug}/session` (no auth, CORS-open). The response is
   `{ token, expiresAt, branding }`. `branding` carries the instance identity so
   a client can render it without a second call:
   `{ displayName, welcome, accentColor, logoUrl }`, resolved from the
   deployment's instance settings in its default language (`logoUrl` is
   absolute). When the endpoint requires Turnstile, this call returns `403` with
   `turnstileSitekey` until a solved `turnstileToken` is supplied (see below).
2. `POST /api/public-chat/{slug}/chat` with `Authorization: Bearer <token>` and a
   body of `{ messages, attachments? }`, where `messages` is an AI SDK
   `UIMessage[]` and `attachments` is an optional `{ name, url }[]` of files
   staged via `/api/uploads`. The response is an AI SDK **`UIMessageStream`**
   (`result.toUIMessageStreamResponse()`), so a browser client consumes it
   directly with `@ai-sdk/react`'s `useChat` — point its transport at the `/chat`
   URL and pass the bearer token as a header. No bespoke parsing.

The model runs a short read-only agent loop over the grant's retrieval tools and
streams a cited answer. Per-session turns are capped by `chatMaxPerSession`; the
session token expires after `sessionTtlSeconds`.

## Turnstile

The widget keys are deployment-wide environment variables, `TURNSTILE_SITE_KEY`
and `TURNSTILE_SECRET_KEY` (see `docs/configuration.md`). Each endpoint opts in
with `turnstileEnabled`. Enabling is rejected unless the deployment carries the
keys, and the operator UI disables the switch in that case. Which hostnames may
solve the widget is the widget's domain allowlist in the Cloudflare dashboard.

The mint flow for an opted-in endpoint:

1. The client POSTs `.../session`. Without a valid `turnstileToken` in the
   body the response is `403` with `{ "error": "human verification required",
"turnstileSitekey": "..." }`.
2. The client renders the widget with that sitekey, solves it, and retries the
   mint with `{ "turnstileToken": "..." }`.
3. Ladan verifies the token server-side against siteverify and mints the
   session.

An endpoint with `turnstileEnabled` on a deployment whose keys were removed
fails closed: the mint returns `503` until the env is restored or the flag is
turned off.

Source: `src/lib/completion-endpoints/store.ts` (grant lifecycle),
`src/lib/completion-endpoints/chat-runner.ts` (tool surface + streaming),
`src/lib/completion-endpoints/turnstile.ts`, `src/app/api/public-chat/[slug]/`,
`src/lib/schemas/completion-endpoint.ts`.
