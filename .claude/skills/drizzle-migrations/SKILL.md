---
name: drizzle-migrations
description: Use when editing src/lib/db/schema.ts, anything under drizzle/migrations/**, or when adding/removing a table, column, index, or constraint. Enforces the hard-remove policy, the generate-then-migrate workflow, and pgvector specifics.
---

# Drizzle migrations

Schema source of truth is `src/lib/db/schema.ts`. SQL migrations under `drizzle/migrations/**` are **generated**, not hand-written.

## Workflow

All commands via docker exec (host bun has wrong network / no devcontainer modules):

```sh
docker exec ladan-dev bash -lc "cd /workspace && bun run db:generate"
docker exec ladan-dev bash -lc "cd /workspace && bun run db:migrate"
docker exec ladan-dev bash -lc "cd /workspace && bun run db:check"   # journal vs SQL consistency
docker exec ladan-dev bash -lc "cd /workspace && bun run db:studio"  # browse, not for edits
```

Workflow:

1. Edit `src/lib/db/schema.ts`.
2. `bun run db:generate` — drizzle-kit writes a new `NNNN_*.sql` plus updates `drizzle/migrations/meta/_journal.json` and `meta/NNNN_snapshot.json`.
3. Review the generated SQL. If drizzle picked a weird column order or split what should be one statement, edit the schema (not the SQL).
4. `bun run db:migrate` to apply against the dev DB.
5. Commit the schema diff + the new migration files + the journal + snapshot together.

Never hand-edit a migration that has already been applied to any deployed DB. If you need to fix it, ship a new migration that corrects forward.

## Hard-remove policy (from CLAUDE.md)

Ladan is **not in production yet** and is **single-tenant per deployment**. The eneo client updates in lockstep.

- Drop the old column / table / constraint in the **same** PR as the new shape.
- No `accepted-but-ignored` wrappers. No soft-deprecation. No back-compat shims.
- A migration that adds a `_v2` column to live alongside `_v1` is a smell — pick one and drop the other.

## Patterns to follow

UUID primary keys:

```ts
id: uuid("id").primaryKey().defaultRandom(),
```

Timezone-aware timestamps (UTC server-side):

```ts
createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
```

Indexes / uniques / checks go in the **second-arg array** (drizzle 0.45 idiom):

```ts
export const apiKey = pgTable(
  "api_key",
  {
    /* columns */
  },
  (t) => [
    uniqueIndex("api_key_token_lookup_prefix_idx").on(t.tokenLookupPrefix),
    check("api_key_scope_check", sql`...`),
  ],
);
```

Binary columns: use the `bytea` `customType` already declared at the top of `schema.ts` — don't redeclare it per file. Reads return a `Buffer`.

Encrypted blobs (provider API keys, audit `row_hash`, AES-GCM ciphertext): all `bytea`. Crypto is centralized in `src/lib/crypto/encryption.ts`.

## pgvector + the two-tier embedding store

There is **no global vector dimension**. Each `embedding_model.dim` is fixed at registration.

Embeddings live in **two tiers**, both managed in `src/lib/db/chunk-embedding-tables.ts` — not in `schema.ts` beyond the static cache:

- **Tier 1 — `embedding_cache`** (a static Drizzle table in `schema.ts`): content-addressed, keyed by `(model_key, content_hash)` where `model_key = embedding_model.seq` and `content_hash = sha256(passagePrefix ‖ chunk.text)`. Stores the model's native vector as portable `real[]` — **no `vector(dim)` column, no HNSW**. Compute-once dedup: an identical string is embedded by the API at most once.
- **Tier 2 — `ce_<coll12hex>_<modelKey>_<dim>_<typeCode>`** derived tables, created at **runtime** by the reconcile worker (not migrations), one per `(collection, model, dim, page-type)`. Each is `(chunk_id, vector(dim))` + an HNSW `vector_cosine_ops` index. The async reconcile worker (`src/lib/reconcile/**`, queue `reconcile`, worker `bun run worker:reconcile:start`) copies vectors from Tier 1, truncating to `dim`. These are the only tables a kNN touches; collection/model/type scope is the table identity (no `WHERE embedding_model_id`/membership join).

`page.type` (enum `e_service | web_page | file`) is set at write time and partitions Tier 2. The legacy per-dim `chunk_embedding_{dim}` tables are gone — a new dim no longer provisions a table at model registration. When adding a new vector column elsewhere, the dim must reference the model row's `dim`, not a hardcoded literal.

## audit_log is append-only

The audit log is hash-chained — see `src/lib/audit/recorder.ts`. A migration that mutates existing rows (or DROPs the table without a chain re-anchor plan) breaks compliance.

Adding new columns to `audit_log`: extend the chain content struct in `recordAudit` AND `verifyChain` together, or the next `verifyChain()` call will report every existing row as `row_hash_mismatch`. Coordinate with whoever owns audit before changing the chain shape.

## Things drizzle-kit gets wrong

- It sometimes generates `ALTER TABLE ... ALTER COLUMN ... DROP DEFAULT` immediately followed by `SET DEFAULT` — collapse those manually only if you're sure the intermediate state is safe.
- For renamed columns, drizzle prompts at generate time whether it's a rename or a drop+add. Pick rename when applicable so existing data is preserved.
- pgvector dimension changes can't be done in place — drop + add, lose the index, rebuild.
