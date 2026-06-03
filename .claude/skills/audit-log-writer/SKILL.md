---
name: audit-log-writer
description: Use whenever adding or modifying a mutating REST route (POST/PUT/PATCH/DELETE) under src/app/api/**, a "use server" action under src/app/actions/**, or any service that mutates DB state. Provides the exact withAudit template and the action-vocabulary rules. Missing audit coverage on a mutation is a code-review blocker.
---

# Audit log writer

Every mutation must land a row in `audit_log` via `withAudit(...)` (or `recordAudit(...)` directly when the wrap shape doesn't fit). The chain is hash-linked and append-only — `recordAudit` catches its own errors and never throws, so the mutation path is never blocked by audit unhappiness.

## Where the wrap goes

**Convention: wrap at the call site, not in the provider layer.**

- REST: inside the route handler (`src/app/api/**/route.ts`), right after validation, around the service call.
- Server action: inside the `"use server"` function (`src/app/actions/*.ts`), around the service call — **unless the resource has a command** in `src/lib/commands/**`. Operator resources (collections, sources, MCP servers, API keys, providers/models, users, evaluations, files) wrap in the **command**, which both the web action and the management MCP tool call. The command passes the explicit actor from its `AuthzContext` (`...actorFields(authz)`) — see the auth-conventions skill — instead of letting `withAudit` auto-fill from the session. Don't add a second wrap in the action.
- BullMQ worker: around the job processor in `src/lib/files/process-file-ingest.ts` / `src/lib/indexer/process-run.ts`.
- MCP `tools/call`: the route (`src/app/mcp/[slug]/route.ts`) centrally writes the `mcp.tool.call` envelope — never add a second `mcp.tool.call` from inside a tool. (A management tool also lands the domain row — `admin.collection.create`, etc. — via its command; that's the intended pair, not a double-audit.)

Why the call site / command: `recordAudit` reads the active OTel span for `traceId`/`spanId`. That context is set by the request handler, not the provider, so wrapping deeper than the command loses linkage.

> **Known gap**: some routes still don't audit (e.g. `POST /api/collections`). Don't cargo-cult those — add the wrap when you touch them.

## Template

```ts
import { withAudit } from "@/lib/audit/audited";

return withAudit(
  {
    action: "admin.collection.create", // must exist in AuditAction union
    targetType: "collection", // resource name, optional but recommended
    targetId: id, // row id, omit if not yet known (create)
    params: parsed, // pass everything; redactor handles secrets
  },
  async () => {
    const created = await createCollection(parsed);
    revalidatePath("/collections"); // server-action only
    return created;
  },
);
```

For non-wrappable shapes (e.g. the MCP transport hook), call `recordAudit(...)` directly — same field set plus `result: "ok" | "error"` and `latencyMs`.

## Action vocabulary

`action` MUST be one of the union values in `src/lib/audit/types.ts`. Adding a new action = edit that union + use it at the call site. **No DB migration** — the column is plain text; the TS union is the schema.

Naming: `domain.subject.verb`.

- `admin.*` — operator-initiated config changes (`admin.api_key.create`, `admin.collection.delete`, `admin.model.set_default`).
- `mcp.*` — MCP transport layer (`mcp.tool.call`, `mcp.session.reconstitute`).
- `file.*` / `crawl.*` — ingest pipelines (`file.upload.accept`, `crawl.run.start`).

If your new action doesn't fit, propose a new domain prefix in the same PR.

## actorKind defaults

| actorKind              | When                                                                 |
| ---------------------- | -------------------------------------------------------------------- |
| `"operator"` (default) | UI / REST session calls                                              |
| `"api-key"`            | MCP tool call resolved via api_key bearer; `actorRef` = `api_key.id` |
| `"mcp-user"`           | MCP tool call resolved via OAuth JWT; `actorRef` = JWT `sub`         |
| `"worker"`             | BullMQ jobs                                                          |
| `"system"`             | Bootstrap / startup tasks                                            |

For MCP actor records, put `callerEmail`, `callerName`, and `scopes` in `params` so incident response can pivot off identity without rejoining the JWT.

## params redaction

Pass the **raw** input. `redactAuditParams` is the single source of truth for what gets masked — pre-redacting at the call site defeats centralization.

The redactor handles tokens, cleartext secrets, file bytes, etc. If you add a new sensitive field type, extend `src/lib/audit/redact.ts` rather than masking at the call site.

## Test pattern

Integration tests should assert that the audit row landed:

```ts
const rows = await db.select().from(auditLog).where(eq(auditLog.action, "admin.api_key.create"));
expect(rows).toHaveLength(1);
expect(rows[0].targetId).toBe(created.id);
expect(rows[0].result).toBe("ok");
```

For failure paths, assert `result: "error"` and a non-empty `errorMessage` (truncated to 1000 chars by the recorder).

## Hash chain — do not bypass

- Inserts hold a fixed Postgres advisory lock (`CHAIN_LOCK_KEY`) so two writers can't share a `prev_hash`.
- `verifyChain()` in `src/lib/audit/recorder.ts` walks the table and re-derives every row's hash. Compliance / test tool only — do not call on the hot path.
- Never `UPDATE` or `DELETE` audit_log rows. The schema enforces append-only at the application level; a manual mutation invalidates every subsequent row's chain.
