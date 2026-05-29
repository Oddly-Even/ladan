# Integrations and authentication model

## Authentication model

Three independent auth surfaces - don't confuse them:

- **Operator session** gates the operator UI and `/api/*` admin REST routes. Backed by a `user` row (argon2id `passwordHash` for `source='local'`, or an OIDC upsert for `source='idp'`). `POST /api/auth/login` sets a signed encrypted cookie; subsequent requests carry it. The deployment ships seeded with one bootstrap user (`admin` / `admin`, `mustChangeCredentials=true`); first login is force-redirected to `/login/change-credentials`. Optional OIDC adds a "Sign in with IdP" button when `OAUTH_CLIENT_ID` + `OAUTH_CLIENT_SECRET` are set.
- **API keys** gate the `/api/uploads` and `/api/uploads/{id}` staging-tier endpoints over `Authorization: Bearer <api_key>`. Mint them in the `/api-keys` UI or via `bun run cli` - plaintext is shown exactly once at creation. API keys are independent of operator sessions and are the right credential for upstream-host integrations.
- **Per-MCP-server bearers** gate `/mcp/{slug}`. Each MCP server has its own argon2id-hashed bearer minted at creation time. API keys and operator sessions are **not** valid for `/mcp/{slug}`.

For OAuth-mode MCP servers, see [OAuth resource-server setup](./oauth.md).

## Integrating with an upstream host

Ladan is single-tenant per deployment. A multi-tenant upstream host can still share one Ladan instance across its tenants: the host holds one operator-minted API key and proxies create/edit/delete calls on its users' behalf, enforcing tenant + space isolation on its own side via a small ownership map. Ladan stores no upstream-side identifiers.

**Endpoints an upstream host typically calls:**

- `POST /api/collections` - creates a Collection AND auto-spawns a paired `knowledge` MCP server (1:1 by slug) in one transaction. Response is `{ collection, mcpServer: { id, slug, name, mcpTokenPreview, mcpBearerToken, mcpEndpoint, templateId, createdAt } }`. The bearer plaintext is returned exactly once - the host persists it.
- `DELETE /api/collections/{slug}` - cascades the paired MCP server.
- `GET /api/mcp-servers` - list every server in the deployment (metadata only, no bearer plaintext). Used for diagnostics + reconnect.
- `POST /api/mcp-servers` - generic template-backed provisioning. Call with `templateId: "file-workbench"` and full `parameterValues` (embedding model id, completion model id, etc.) to mint a per-tenant file-workbench server.
- `POST /api/mcp-servers/{id}/rotate-bearer` - recovery path when the host loses a stored bearer. Returns a fresh plaintext; the old bearer is rejected on the next `/mcp/{slug}` call.
