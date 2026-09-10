import { sql, type SQL } from "drizzle-orm";
import type { PageDateSources, RobotsSnapshot } from "@oddly-even/kravla";
import type { AudioMetadata, TranscriptSegment } from "@/lib/files/extract";
import type {
  EvalArm,
  EvalCitation,
  EvalRunSummary,
  EvalTranscript,
  ExpectedSource,
  MetricKind,
  SearchHit,
} from "@/lib/eval/types";
import type { OwuiPairingConfig } from "@/lib/openwebui/pairing-types";
import type { Capability } from "@/lib/mcp/tools/capabilities";
import type { ApiKeySurface } from "@/lib/auth/surfaces";
import type { DcatEndpointConfig } from "@/lib/dcat/endpoint-config";
import type { DcatState } from "@/lib/dcat/consumer/types";
import type { GoalExample } from "@/lib/goal-settings/types";
import { PII_KINDS, type PiiCounts, type PiiMatches } from "@/lib/pii/kinds";
import type { RetrievedSource } from "@/lib/analytics/query-signal";
import type { BriefEnrichment } from "@/lib/brief/types";
import type { ServicePublicationPresentation, ServiceSetupState } from "@/lib/schemas/service";
import type { ProvisionGrantTarget } from "@/lib/schemas/provisioning";
import { USER_ROLES } from "@/lib/auth/rbac";
import { AUTHORITY_TIER_VALUES } from "@/lib/authority/tiers";
import { RUNTIME_POLICY_MODES } from "@/lib/runtime/policy-modes";
import { DATASET_PROVIDER_IDS, type CatalogSector } from "@/lib/source-catalog/types";
import {
  BUNDLE_RESOURCE_STATES,
  BUNDLE_SIGNATURE_STATES,
  BUNDLE_TARGET_TYPES,
} from "@/lib/bundles/types";
import type { BundleManifest as BundleManifestJson } from "@/lib/bundles/manifest";
import { UPSTREAM_STATES, type UpstreamSweepStats } from "@/lib/integrations/upstream-status";
import { DATA_LOCALITY_VALUES, SENSITIVITY_LEVEL_VALUES } from "@/lib/confidentiality/levels";
import {
  type AnyPgColumn,
  bigint,
  bigserial,
  boolean,
  check,
  customType,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  real,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * `bytea` column type — Postgres binary string. Drizzle doesn't ship one
 * out of the box; this `customType` wraps it so we get `Buffer`-typed
 * reads/writes for content hashes, AES-GCM ciphertext, etc.
 */
const bytea = customType<{ data: Buffer; notNull: false; default: false }>({
  dataType() {
    return "bytea";
  },
});

/**
 * `real[]` column type — a Postgres float4 array. Used by `embedding_cache`
 * to store a model's native embedding in a portable, dim-agnostic form (no
 * `vector(N)` type, no index). float4 matches pgvector's internal precision,
 * so copying a cached vector into a `vector(dim)` Tier-2 column is lossless.
 * postgres.js maps `real[] <-> number[]` natively.
 */
const realArray = customType<{ data: number[]; driverData: number[] }>({
  dataType() {
    return "real[]";
  },
});

/**
 * `tsvector` column type — Postgres full-text search vector. Drizzle has no
 * built-in, so this `customType` names it for use in a generated column (see
 * `chunk.textSearch`). We only ever read it through raw `sql` (the keyword
 * half of hybrid search), never through Drizzle-typed selects, so `string` is
 * a nominal placeholder.
 */
const tsvector = customType<{ data: string }>({
  dataType() {
    return "tsvector";
  },
});

// ---------------------------------------------------------------------------
// Provider credentials & embedding models
// ---------------------------------------------------------------------------

export const providerCredential = pgTable(
  "provider_credential",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind", {
      enum: ["openai", "anthropic", "openai-compatible"],
    }).notNull(),
    label: text("label").notNull(),
    baseUrl: text("base_url"),
    /**
     * Data-locality / trust axis — where this credential's models egress data
     * (see `src/lib/confidentiality/levels.ts`). Auto-defaulted from `kind` at
     * create (`external`) and operator-confirmable. Drives the confidentiality
     * gate: a model may only process data up to its locality's clearance.
     */
    dataLocality: text("data_locality", { enum: DATA_LOCALITY_VALUES })
      .notNull()
      .default("external"),
    apiKeyEncrypted: bytea("api_key_encrypted").notNull(),
    apiKeyPreview: text("api_key_preview").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("provider_credential_kind_label_uq").on(t.kind, t.label)],
);

// ---------------------------------------------------------------------------
// OpenWebUI integration
// ---------------------------------------------------------------------------

/**
 * A stored connection to an external OpenWebUI instance, used by the
 * `openwebui-models` MCP integration to call OpenWebUI's admin API
 * (`/api/v1/models/...`) on the operator's behalf. Mirrors `provider_credential`:
 * the admin token is AES-GCM encrypted at rest (`src/lib/crypto/encryption.ts`)
 * and only its last 4 chars (`admin_token_preview`) are shown in the UI. The
 * token is decrypted only at tool-call time. Multiple rows are allowed (e.g.
 * staging + prod), referenced by id from a server's template parameters.
 */
export const openwebuiConnection = pgTable(
  "openwebui_connection",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    label: text("label").notNull(),
    baseUrl: text("base_url").notNull(),
    /**
     * Host (incl. port) parsed from `base_url`. Denormalized + uniquely indexed
     * so `findConnectionSecretForUrl` is an exact-match lookup, not a full-table
     * JS scan, and one OpenWebUI host maps to exactly one connection (one OWUI =
     * one pairing).
     */
    host: text("host").notNull(),
    adminTokenEncrypted: bytea("admin_token_encrypted").notNull(),
    adminTokenPreview: text("admin_token_preview").notNull(),
    /**
     * The restricted-scope `api_key` OpenWebUI calls back with once paired.
     * `set null` on delete so revoking the key doesn't orphan the row; pairing
     * reuses this id (cleartext is unrecoverable, so a re-pair never re-mints).
     */
    callbackApiKeyId: uuid("callback_api_key_id").references(() => apiKey.id, {
      onDelete: "set null",
    }),
    /** OpenWebUI-side state created at pairing time; null until paired. */
    owuiConfig: jsonb("owui_config").$type<OwuiPairingConfig>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("openwebui_connection_label_uq").on(t.label),
    uniqueIndex("openwebui_connection_host_uq").on(t.host),
  ],
);

/**
 * Deployment-wide overrides for the curated content Ladan provisions into a
 * paired OpenWebUI instance (slash-command recipes, the default model name +
 * tool-aware system prompt + starter chips that seed a grant-provisioned model,
 * and the banner). A single row (`id` pinned to
 * 'singleton' by a CHECK): the org has one identity, shared across connections.
 * Every column is nullable — a null means "fall back to the coded default in
 * `src/lib/openwebui/defaults.ts`" (resolved per the org's language/name). Edited
 * on /integrations/openwebui/content; read via `resolveOpenWebUiContent`.
 */
export const openwebuiContent = pgTable(
  "openwebui_content",
  {
    id: text("id").primaryKey().default("singleton"),
    assistantName: text("assistant_name"),
    assistantSystemPrompt: text("assistant_system_prompt"),
    bannerContent: text("banner_content"),
    bannerType: text("banner_type", { enum: ["info", "warning", "error", "success"] }),
    suggestionPrompts: text("suggestion_prompts").array(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("openwebui_content_singleton", sql`${t.id} = 'singleton'`)],
);

/**
 * Vendor-neutral curated prompt recipes — the single source projected to BOTH
 * the MCP `prompts` primitive (Eneo, native clients) and OpenWebUI slash-command
 * presets, so an org sees the same recipes whichever integration it uses.
 *
 * One row per recipe, keyed on the stable id derived from the command
 * (`idFromCommand`). The table is an OVERLAY on the coded default catalog in
 * `src/lib/recipes/catalog.ts`, not a replacement for it: a row whose id matches
 * a coded default overrides that default in place, a row with a new id appends,
 * and a **tombstone** (`deleted_at` set, content columns null) suppresses a coded
 * default the operator removed. An empty table ⇒ pure coded defaults. The merge
 * lives in `resolveStoredRecipes`.
 *
 * The overlay grain is what lets a bundle own one recipe, notice that the
 * operator edited *that* recipe, and offer adopt-or-keep on it — impossible
 * against the wholesale array this replaced.
 */
export const recipe = pgTable(
  "recipe",
  {
    /** Stable recipe id (`idFromCommand`), e.g. "overview". Also the MCP prompt name. */
    id: text("id").primaryKey(),
    /** Authoring order in the effective list; coded defaults carry their catalog index. */
    position: integer("position").notNull(),
    command: text("command"),
    title: text("title"),
    /** Instruction template with `{{var}}` placeholders. */
    body: text("body"),
    /** ANY-OF tool-kind gate ([] ⇒ always available). */
    requiresTools: jsonb("requires_tools").$type<string[]>().notNull().default([]),
    /** Tombstone marker: a coded default the operator removed. Content columns are null. */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    /** Provenance. A bundle-owned recipe is tracked by `bundle_resource`. */
    source: text("source", { enum: ["operator", "bundle"] })
      .notNull()
      .default("operator"),
    bundleId: uuid("bundle_id").references(() => bundle.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      "recipe_content_or_tombstone",
      sql`${t.deletedAt} IS NOT NULL OR (${t.command} IS NOT NULL AND ${t.title} IS NOT NULL AND ${t.body} IS NOT NULL)`,
    ),
  ],
);

/**
 * The source catalog (källkatalog) — the curated registry of open-data sources
 * an operator can install without hunting for URLs. Externalized from the
 * in-repo arrays (`src/lib/source-catalog/{feeds,crawls,datasets}.ts`) so a
 * distributable bundle can own catalog rows the same way it owns recipes.
 *
 * The repo stays the source of truth for BUILTIN content: the arrays are
 * reconciled into this table on every `db:migrate` (`syncBuiltinCatalogEntries`),
 * so adding an entry upstream is still a one-line array edit. The table is not
 * operator-editable — which is why a bundle can claim a builtin entry by id
 * with no conflict to resolve.
 *
 * Kind-specific columns are null off-kind and required on-kind (see the CHECK).
 * `providerId` names a code-registered `DatasetProvider` — provider CODE is
 * never bundle content, only the configuration that points at it.
 */
export const catalogEntry = pgTable(
  "catalog_entry",
  {
    /** Stable catalog id, e.g. "riksdagen-sfs". The picker key and the tag suffix. */
    id: text("id").primaryKey(),
    kind: text("kind", { enum: ["feed", "crawl", "dataset"] }).notNull(),
    /** Authoring order across the whole catalog, so the picker stays stable. */
    position: integer("position").notNull(),
    /** Grouping label shown to the operator (e.g. "Riksdagen", "Boverket"). */
    provider: text("provider").notNull(),
    label: text("label").notNull(),
    description: text("description").notNull(),
    /** `CatalogSector[]` — opt-in filtering tags. */
    sectors: jsonb("sectors").$type<CatalogSector[]>().notNull().default([]),
    /** Seeded onto the installed source's `data_source.authority_tier`. */
    authority: text("authority", { enum: AUTHORITY_TIER_VALUES }),
    /** kind=feed: the RSS/Atom URL, or a page that autodiscovers one. */
    feedUrl: text("feed_url"),
    /** kind=crawl: the verified seed URL. */
    seedUrl: text("seed_url"),
    crawlType: text("crawl_type", { enum: ["crawl", "sitemap"] }),
    depth: integer("depth"),
    crawlScope: text("crawl_scope", { enum: ["depth_limited", "path_prefix"] }),
    /** kind=dataset: `DatasetProvider` registry id (src/lib/source-catalog/providers/). */
    providerId: text("provider_id", { enum: DATASET_PROVIDER_IDS }),
    /**
     * Provenance. `builtin` rows are reconciled from the in-repo arrays on every
     * migrate; `bundle` rows are owned by an installed bundle and left alone by
     * that sweep. A bundle install CLAIMS a builtin entry by id — pure ownership
     * transfer, no conflict, because the catalog was never operator-editable.
     */
    source: text("source", { enum: ["builtin", "bundle"] })
      .notNull()
      .default("builtin"),
    bundleId: uuid("bundle_id").references(() => bundle.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("catalog_entry_kind_idx").on(t.kind),
    check(
      "catalog_entry_kind_fields",
      sql`CASE ${t.kind}
        WHEN 'feed' THEN ${t.feedUrl} IS NOT NULL
        WHEN 'crawl' THEN ${t.seedUrl} IS NOT NULL AND ${t.crawlType} IS NOT NULL AND ${t.depth} IS NOT NULL AND ${t.crawlScope} IS NOT NULL
        WHEN 'dataset' THEN ${t.providerId} IS NOT NULL
        ELSE false END`,
    ),
  ],
);

/**
 * Operator-customizable starter examples for the goal-funnel ("Bygg från ändamål")
 * wizard — the clickable chips that prefill the goal textarea. A single row
 * (`id` pinned to 'singleton' by a CHECK). `examples` null ⇒ fall back to the
 * coded defaults in `src/lib/goal-settings/defaults.ts` (resolved per locale); a
 * list (even empty) replaces it wholesale. Edited on /prompts; read via
 * `resolveGoalExamples` in the goal-funnel inputs loader.
 */
export const goalExampleSetting = pgTable(
  "goal_example_setting",
  {
    id: text("id").primaryKey().default("singleton"),
    examples: jsonb("examples").$type<GoalExample[]>(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("goal_example_setting_singleton", sql`${t.id} = 'singleton'`)],
);

/**
 * Instance-wide settings edited on the `/settings` hub — the deployment's
 * identity (name, timezone, default interface language) and resident-facing
 * branding (logo, accent color, chat display name, welcome greeting). A single
 * row (`id` pinned to 'singleton' by a CHECK): one deployment, one instance.
 * Every column is nullable — a null means "fall back to the coded default in
 * `src/lib/instance-settings/defaults.ts`". The logo bytes live in object
 * storage; `logoObjectKey` + `logoMime` point at them (served by
 * `/api/branding/logo`). Read via `resolveInstanceSettings`.
 */
export const instanceSettings = pgTable(
  "instance_settings",
  {
    id: text("id").primaryKey().default("singleton"),
    instanceName: text("instance_name"),
    timezone: text("timezone"),
    defaultLocale: text("default_locale", { enum: ["sv", "en"] }),
    accentColor: text("accent_color", {
      enum: ["falu", "green", "blue", "purple", "ochre"],
    }),
    chatDisplayName: text("chat_display_name"),
    welcomeMessage: text("welcome_message"),
    logoObjectKey: text("logo_object_key"),
    logoMime: text("logo_mime"),
    /**
     * Opt-in switch for `query_signal` logging (null = off). Privacy posture:
     * citizen questions are only recorded after an operator turns this on —
     * read fail-closed via `src/lib/analytics/query-tracking.ts`.
     */
    queryTrackingEnabled: boolean("query_tracking_enabled"),
    /**
     * Per-source-type enable map (`web`/`push`/`curated`/`open-data`); a
     * missing key falls back to the coded default in
     * `src/lib/instance-settings/defaults.ts` — push defaults OFF (poweruser
     * feature). Gates source CREATION only: existing sources keep running when
     * a type is later disabled.
     */
    sourceTypeSettings:
      jsonb("source_type_settings").$type<
        Partial<Record<"web" | "push" | "curated" | "open-data", boolean>>
      >(),
    /**
     * Free-form markdown the grounding tool (`get_chat_grounding`, served by
     * the `grounding` system mount and every runtime channel) appends to its
     * response — deployment terminology, fiscal year, primary website. Was the
     * grounding endpoint's `extra_context` template parameter before the
     * mount consolidation (migration 0163).
     */
    groundingExtraContext: text("grounding_extra_context"),
    /**
     * DCAT publishing config for the `management` system mount's files surface
     * (`/dcat/management/…`). Was `mcp_server.dcat` on the seeded management
     * row before the mount consolidation (migration 0163). Null ⇒ not
     * published.
     */
    managementDcat: jsonb("management_dcat").$type<DcatEndpointConfig | null>(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("instance_settings_singleton", sql`${t.id} = 'singleton'`)],
);

// ---------------------------------------------------------------------------
// Eneo integration
// ---------------------------------------------------------------------------

/**
 * A stored connection to an external Eneo instance, used by the Eneo
 * integration to register Ladan's MCP servers in Eneo on the operator's behalf
 * (`/api/v1/mcp-servers/...` via the `X-API-Key` header). Mirrors
 * `openwebui_connection`: the service key is AES-GCM encrypted at rest
 * (`src/lib/crypto/encryption.ts`) and only its last 4 chars
 * (`service_key_preview`) are shown in the UI; it is decrypted only at command
 * time. The service key is a tenant-scoped admin key the operator mints in
 * Eneo's own UI (Eneo blocks API-key creation over its API).
 */
export const eneoConnection = pgTable(
  "eneo_connection",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    label: text("label").notNull(),
    baseUrl: text("base_url").notNull(),
    /** Host (incl. port) parsed from `base_url`; uniquely indexed (one Eneo = one connection). */
    host: text("host").notNull(),
    serviceKeyEncrypted: bytea("service_key_encrypted").notNull(),
    serviceKeyPreview: text("service_key_preview").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("eneo_connection_label_uq").on(t.label),
    uniqueIndex("eneo_connection_host_uq").on(t.host),
  ],
);

export const embeddingModel = pgTable(
  "embedding_model",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    providerCredentialId: uuid("provider_credential_id")
      .references(() => providerCredential.id)
      .notNull(),
    modelName: text("model_name").notNull(),
    dim: integer("dim").notNull(),
    /**
     * Short, stable, identifier-safe handle for this model. Used as the
     * `model_key` in `embedding_cache` rows and baked into the dynamic
     * Tier-2 derived-table names (`chunk-embedding-tables.ts`). A bigserial
     * because the UUID `id` is too long for the 63-char identifier budget
     * and `(provider_credential_id, model_name)` is operator-mutable; `seq`
     * never changes after insert.
     */
    seq: bigserial("seq", { mode: "number" }).notNull(),
    /**
     * Operator-entered pricing. Both columns either set together or both
     * NULL — enforced by the CHECK below. Embeddings bill on input tokens
     * only; there is no output-token charge. NULL means the model is
     * unpriced: usage_event rows still record token counts, but cost
     * columns will be NULL.
     */
    pricingCurrency: text("pricing_currency"),
    inputPricePerMillion: numeric("input_price_per_million", { precision: 18, scale: 8 }),
    /**
     * Per-model chunking config. Stored in **tokens** (cl100k_base), not
     * characters — so Swedish text and English text get equivalent
     * semantic-density chunks. Operator can override per model when
     * registering; defaults are reasonable for most modern embedding
     * models with ≥2k token context (text-embedding-3-small, nomic, BGE).
     */
    chunkSize: integer("chunk_size").notNull().default(512),
    chunkOverlap: integer("chunk_overlap").notNull().default(64),
    /**
     * Required prefixes for some model families. e5: "passage: " / "query: ",
     * nomic-embed-text: "search_document: " / "search_query: ", Snowflake
     * Arctic: empty / "Represent this sentence for searching relevant
     * passages: ", OpenAI / BGE-non-icl: both empty. Without the right
     * prefix, retrieval quality silently collapses on the affected models.
     * Stored as raw strings so the operator can paste exactly what their
     * model card prescribes.
     */
    passagePrefix: text("passage_prefix").notNull().default(""),
    queryPrefix: text("query_prefix").notNull().default(""),
    /**
     * `true` for the single model the operator wants pre-selected in
     * collection-create / template-pick dialogs. At most one row may be
     * true; enforced by the partial unique index below. The service-layer
     * `setEmbeddingModelDefault` does the clear-then-set in a transaction
     * so toggling never violates the constraint.
     */
    isDefault: boolean("is_default").notNull().default(false),
    /**
     * Optional same-model standby provider. Must serve the EXACT same
     * weights as the active credential (vectors in the `ce_*` tables are
     * keyed by this model) — validated by the cosine probe in
     * `src/lib/providers/embedding-probe.ts` when set and again before
     * every swap. A swap atomically EXCHANGES this column with
     * `provider_credential_id`, so swapping back is the same operation.
     */
    standbyProviderCredentialId: uuid("standby_provider_credential_id").references(
      () => providerCredential.id,
    ),
    /**
     * Wire-level model id the STANDBY credential serves, when it differs
     * from `model_name` (vLLM-style hosts often prefix the same weights,
     * e.g. `intfloat/multilingual-e5-large-instruct` vs the bare name).
     * NULL means the standby serves the identical wire id. A swap
     * exchanges this column with `model_name` alongside the credentials.
     */
    standbyModelName: text("standby_model_name"),
    /**
     * Set when an automatic failover flipped the active credential
     * (reserved for the failover phase); cleared by a manual swap.
     */
    failoverAt: timestamp("failover_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("embedding_model_provider_model_uq").on(t.providerCredentialId, t.modelName),
    check(
      "embedding_model_standby_distinct",
      sql`${t.standbyProviderCredentialId} IS DISTINCT FROM ${t.providerCredentialId}`,
    ),
    check(
      "embedding_model_standby_name_requires_standby",
      sql`${t.standbyModelName} IS NULL OR ${t.standbyProviderCredentialId} IS NOT NULL`,
    ),
    check(
      "embedding_model_standby_name_distinct",
      sql`${t.standbyModelName} IS DISTINCT FROM ${t.modelName}`,
    ),
    uniqueIndex("embedding_model_seq_uq").on(t.seq),
    uniqueIndex("embedding_model_one_default")
      .on(t.isDefault)
      .where(sql`${t.isDefault} = true`),
    check(
      "embedding_model_pricing_currency_format",
      sql`${t.pricingCurrency} IS NULL OR ${t.pricingCurrency} ~ '^[A-Z]{3}$'`,
    ),
    check(
      "embedding_model_price_currency_consistency",
      sql`(${t.pricingCurrency} IS NULL) = (${t.inputPricePerMillion} IS NULL)`,
    ),
  ],
);

/**
 * Tier-1 global embedding cache — compute-once, content-addressed store. A
 * row caches the model's NATIVE full-length vector for one exact input
 * string, so an identical string is never sent to the embedding API twice.
 *
 *  - `modelKey` is `embedding_model.seq` (a stable handle, NOT a Drizzle FK:
 *    the cache deliberately outlives model-row churn — orphaned rows are
 *    harmless, never matched once nothing references that key).
 *  - `contentHash` = sha256(passagePrefix ‖ text), the EXACT bytes sent to
 *    the API. Because `passagePrefix` is operator-editable, hashing the real
 *    input gives automatic invalidation on a prefix edit (the hash changes →
 *    cache miss → re-embed).
 *  - `embedding` is stored as `real[]` (portable, dim-agnostic, no index).
 *    Tier-2 derived tables copy from here and truncate to their `dim`.
 *
 * Lookups are exact-match by the PK; there is intentionally no vector index.
 */
export const embeddingCache = pgTable(
  "embedding_cache",
  {
    modelKey: integer("model_key").notNull(),
    contentHash: bytea("content_hash").notNull(),
    embedding: realArray("embedding").notNull(),
    /** Native length of `embedding` (the model's full output dimensionality). */
    dim: integer("dim").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.modelKey, t.contentHash] })],
);

/**
 * Chat/completion model registry — the LLM counterpart to `embedding_model`.
 * Each row pins a (provider credential, wire-level model id) pair under a
 * human-readable name. Templates reference completion models by id (via the
 * `completion_model_single` parameter type) so operators pick from a
 * dropdown instead of typing UUIDs + model strings by hand.
 *
 * Sampling params (temperature, top_p, max_tokens, system prompts) are
 * deliberately NOT stored here — they belong to the caller (qa graph,
 * summarize graph, future tools) so a single model row can drive many
 * different prompt strategies. If per-row defaults become useful later,
 * they're additive columns.
 */
export const completionModel = pgTable(
  "completion_model",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    providerCredentialId: uuid("provider_credential_id")
      .references(() => providerCredential.id)
      .notNull(),
    /** Wire-level model id, e.g. `gpt-4o-mini`, `claude-3-5-sonnet-latest`, `meta-llama/Llama-3.1-8B-Instruct`. */
    modelName: text("model_name").notNull(),
    /**
     * Operator-entered pricing. `pricingCurrency` + `inputPricePerMillion` +
     * `outputPricePerMillion` are filled together or all NULL — the CHECK
     * below enforces that. `cachedInputPricePerMillion` is independently
     * optional (only OpenAI-style prompt caching uses it).
     *
     * Native currency per model: USD for OpenAI/Anthropic, SEK for AI
     * Sweden / Spaces / Telia, EUR for some EU-hosted compatible providers.
     * Ladan never converts between currencies.
     */
    pricingCurrency: text("pricing_currency"),
    inputPricePerMillion: numeric("input_price_per_million", { precision: 18, scale: 8 }),
    outputPricePerMillion: numeric("output_price_per_million", { precision: 18, scale: 8 }),
    cachedInputPricePerMillion: numeric("cached_input_price_per_million", {
      precision: 18,
      scale: 8,
    }),
    /**
     * `true` for the single completion model the operator wants
     * pre-selected in file-workbench template parameters. At most one row
     * may be true; enforced by the partial unique index below.
     */
    isDefault: boolean("is_default").notNull().default(false),
    /**
     * `true` for the chat model used by platform assistant helpers
     * (description drafts, future label/summary suggestions). Separate from
     * `isDefault` so helper prompts do not accidentally follow a
     * file-workbench QA model choice.
     */
    isHelperDefault: boolean("is_helper_default").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("completion_model_provider_model_uq").on(t.providerCredentialId, t.modelName),
    uniqueIndex("completion_model_one_default")
      .on(t.isDefault)
      .where(sql`${t.isDefault} = true`),
    uniqueIndex("completion_model_one_helper_default")
      .on(t.isHelperDefault)
      .where(sql`${t.isHelperDefault} = true`),
    check(
      "completion_model_pricing_currency_format",
      sql`${t.pricingCurrency} IS NULL OR ${t.pricingCurrency} ~ '^[A-Z]{3}$'`,
    ),
    check(
      "completion_model_price_currency_consistency",
      sql`(${t.pricingCurrency} IS NULL
            AND ${t.inputPricePerMillion} IS NULL
            AND ${t.outputPricePerMillion} IS NULL
            AND ${t.cachedInputPricePerMillion} IS NULL)
         OR (${t.pricingCurrency} IS NOT NULL
            AND ${t.inputPricePerMillion} IS NOT NULL
            AND ${t.outputPricePerMillion} IS NOT NULL)`,
    ),
  ],
);

/**
 * Reranking models — a cross-encoder relevance reranker registered against a
 * provider credential, mirroring `embedding_model` / `completion_model`.
 * Used to reorder candidate passages by relevance after the dense kNN
 * (search_knowledge `precise` mode + deep_retrieve). The reranker rides the
 * existing `openai-compatible` credential kind and calls the provider's
 * Cohere-style `POST {baseUrl}/rerank` endpoint (e.g. a provider's
 * `bge-reranker-v2-m3`).
 *
 * Input-billed per million tokens, mirroring `embedding_model` (a reranker
 * generates no output). Pricing is a single `inputPricePerMillion`; token
 * counts come from the provider's `/rerank` response `usage` block — see
 * `computeCost`. A provider that omits `usage` records the call uncosted.
 */
export const rerankModel = pgTable(
  "rerank_model",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    providerCredentialId: uuid("provider_credential_id")
      .references(() => providerCredential.id)
      .notNull(),
    /** Wire-level model id, e.g. `bge-reranker-v2-m3`. */
    modelName: text("model_name").notNull(),
    /** Reranker context window in tokens. Documents are truncated to fit each
     * (query, document) pair within it before scoring; NULL falls back to a
     * conservative 512-token default (the bge-reranker family's window). */
    maxInputTokens: integer("max_input_tokens"),
    /** Native currency per model — Ladan never converts. Both fields set together or both NULL. */
    pricingCurrency: text("pricing_currency"),
    inputPricePerMillion: numeric("input_price_per_million", { precision: 18, scale: 8 }),
    /** At most one row may be the default; enforced by the partial unique index. */
    isDefault: boolean("is_default").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("rerank_model_provider_model_uq").on(t.providerCredentialId, t.modelName),
    uniqueIndex("rerank_model_one_default")
      .on(t.isDefault)
      .where(sql`${t.isDefault} = true`),
    check(
      "rerank_model_pricing_currency_format",
      sql`${t.pricingCurrency} IS NULL OR ${t.pricingCurrency} ~ '^[A-Z]{3}$'`,
    ),
    check(
      "rerank_model_price_currency_consistency",
      sql`(${t.pricingCurrency} IS NULL) = (${t.inputPricePerMillion} IS NULL)`,
    ),
  ],
);

/**
 * Registered speech-to-text model. Mirrors `rerank_model` (a credential FK +
 * wire-level model name + single default), but priced **per minute of audio**
 * rather than per token: every transcription provider bills by duration
 * (e.g. KB-Whisper hosting at €3 / 1,000 min, OpenAI whisper-1 at $0.006 / min). Cost is
 * `durationSeconds / 60 * pricePerMinute`. Self-hosted / EU-sovereign Whisper
 * (a host serving KBLab's KB-Whisper) is reached through an `openai-compatible`
 * credential's `baseUrl` → `POST {baseUrl}/audio/transcriptions`.
 */
export const transcriptionModel = pgTable(
  "transcription_model",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    providerCredentialId: uuid("provider_credential_id")
      .references(() => providerCredential.id)
      .notNull(),
    /** Wire-level model id, e.g. `KBLab/kb-whisper-large`, `whisper-1`, `gpt-4o-transcribe`. */
    modelName: text("model_name").notNull(),
    /** Native currency per model — Ladan never converts. Both fields set together or both NULL. */
    pricingCurrency: text("pricing_currency"),
    /** Per-minute-of-audio rate. The de facto transcription billing unit. */
    pricePerMinute: numeric("price_per_minute", { precision: 18, scale: 8 }),
    /** At most one row may be the default; enforced by the partial unique index. */
    isDefault: boolean("is_default").notNull().default(false),
    /**
     * Optional same-model standby provider (e.g. KB-Whisper on a second
     * host). A swap atomically EXCHANGES this column with
     * `provider_credential_id`. Unlike embeddings there is no automated
     * weight probe — transcripts are not identity-keyed, so the operator
     * vouches that the standby serves the same model.
     */
    standbyProviderCredentialId: uuid("standby_provider_credential_id").references(
      () => providerCredential.id,
    ),
    /**
     * Wire-level model id the standby credential serves when it differs
     * from `model_name`. NULL means identical. Exchanged with `model_name`
     * on swap, same semantics as `embedding_model.standby_model_name`.
     */
    standbyModelName: text("standby_model_name"),
    /** Reserved for the failover phase; cleared by a manual swap. */
    failoverAt: timestamp("failover_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("transcription_model_provider_model_uq").on(t.providerCredentialId, t.modelName),
    check(
      "transcription_model_standby_distinct",
      sql`${t.standbyProviderCredentialId} IS DISTINCT FROM ${t.providerCredentialId}`,
    ),
    check(
      "transcription_model_standby_name_requires_standby",
      sql`${t.standbyModelName} IS NULL OR ${t.standbyProviderCredentialId} IS NOT NULL`,
    ),
    check(
      "transcription_model_standby_name_distinct",
      sql`${t.standbyModelName} IS DISTINCT FROM ${t.modelName}`,
    ),
    uniqueIndex("transcription_model_one_default")
      .on(t.isDefault)
      .where(sql`${t.isDefault} = true`),
    check(
      "transcription_model_pricing_currency_format",
      sql`${t.pricingCurrency} IS NULL OR ${t.pricingCurrency} ~ '^[A-Z]{3}$'`,
    ),
    check(
      "transcription_model_price_currency_consistency",
      sql`(${t.pricingCurrency} IS NULL) = (${t.pricePerMinute} IS NULL)`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// Collections & sources
// ---------------------------------------------------------------------------

/**
 * A Collection is a logical grouping of CrawlSources (via `collection_source`)
 * with a pinned embedding model. MCP endpoints reference collections
 * explicitly through their template `parameterValues`; creating a collection
 * also mints a paired knowledge endpoint scoped to exactly that collection
 * and operators wire any collection into an endpoint by hand,
 * endpoints from the MCP servers page.
 */
export const collection = pgTable("collection", {
  id: uuid("id").primaryKey().defaultRandom(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  /**
   * Operator-authored, END-USER-FACING plain-language description of what
   * this knowledge space helps with ("Svar på frågor om bygglov och
   * detaljplaner …"). Written in the org's language, NOT localized — it is
   * relayed verbatim to chat users by the `describe_scope` tool and the
   * per-grant launch kit. Null ⇒ those surfaces fall back to the name +
   * derived stats.
   */
  audienceDescription: text("audience_description"),
  /**
   * Operator-authored example questions end users could ask against this
   * collection (org-language strings). Surfaced by `describe_scope` and the
   * launch kit as "prova att fråga …" suggestions.
   */
  exampleQuestions: jsonb("example_questions").$type<string[]>(),
  embeddingModelId: uuid("embedding_model_id")
    .references(() => embeddingModel.id)
    .notNull(),
  /**
   * Lifecycle hint, not an authorization gate. `true` means an upstream
   * integration provisioned this row and expects it to stay consistent
   * with its own state; the operator UI still allows edits and deletes
   * but collapses these rows into an accordion to keep the list scannable.
   * `false` means the operator owns the lifecycle directly. Paired MCP
   * servers inherit this flag from their collection.
   */
  externallyManaged: boolean("externally_managed").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Which embedding models have live Tier-2 (`ce_*`) tables for a collection.
 * `collection.embedding_model_id` is the single ACTIVE model that search
 * resolves; THIS table is the superset of models the reconcile worker must
 * keep tables for. That lets an embedding-model migration build the target
 * model's vectors ('building') while the active model still serves search,
 * then flip atomically and retain the old model ('retained') for rollback.
 *
 * Reconcile drops any `ce_*` table whose `(collection, model)` is NOT a member
 * here — so seeding one `active` row per existing collection is mandatory in
 * the same migration that creates this table (see the data backfill in the
 * generated SQL), or the first reconcile would delete every live table.
 *
 * Roles:
 *  - `active`   — mirrors `collection.embedding_model_id`; search reads it.
 *                 Exactly one per collection (partial unique index).
 *  - `building` — a migration target being backfilled; not yet serving.
 *  - `retained` — a former active model kept for rollback after a cutover;
 *                 removed by the migration cleanup step (which then drops its
 *                 `ce_*` tables + chunk rows).
 */
export const collectionEmbeddingModel = pgTable(
  "collection_embedding_model",
  {
    collectionId: uuid("collection_id")
      .references(() => collection.id, { onDelete: "cascade" })
      .notNull(),
    embeddingModelId: uuid("embedding_model_id")
      .references(() => embeddingModel.id)
      .notNull(),
    role: text("role", { enum: ["active", "building", "retained"] }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.collectionId, t.embeddingModelId] }),
    uniqueIndex("collection_embedding_model_one_active")
      .on(t.collectionId)
      .where(sql`${t.role} = 'active'`),
  ],
);

/**
 * Tracks a bulk "retire model A → model B" migration. One row per run;
 * per-collection progress lives in `model_migration_collection`. Status walks:
 * `running` → `cutover` (every collection flipped to B, A retained) →
 * `cleaned` (A's vectors + chunks dropped, A now deletable). `failed` if a
 * collection job errored irrecoverably. `rolled_back` if the operator reverted
 * a cutover back to A.
 */
export const modelMigration = pgTable("model_migration", {
  id: uuid("id").primaryKey().defaultRandom(),
  fromModelId: uuid("from_model_id")
    .references(() => embeddingModel.id)
    .notNull(),
  toModelId: uuid("to_model_id")
    .references(() => embeddingModel.id)
    .notNull(),
  status: text("status", {
    // `discarded` = the target model's footprint was torn down after a failed
    // or rolled-back migration (no live vectors left). Distinct from `cleaned`,
    // which drops the SOURCE model after a successful cutover.
    enum: ["running", "cutover", "cleaned", "failed", "rolled_back", "discarded"],
  })
    .notNull()
    .default("running"),
  error: text("error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Per-collection progress for a `model_migration`. One row per (migration,
 * collection). `chunksTotal`/`chunksDone` drive the operator progress bar
 * during backfill. Status walks: `pending` → `backfilling` → `reconciling` →
 * `ready` (B's tables verified populated) → `cutover` (pin flipped to B).
 */
export const modelMigrationCollection = pgTable(
  "model_migration_collection",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    migrationId: uuid("migration_id")
      .references(() => modelMigration.id, { onDelete: "cascade" })
      .notNull(),
    collectionId: uuid("collection_id")
      .references(() => collection.id, { onDelete: "cascade" })
      .notNull(),
    status: text("status", {
      // `rolled_back` is terminal: the collection was reverted to the source
      // model and the target model's build was torn down.
      enum: ["pending", "backfilling", "reconciling", "ready", "cutover", "failed", "rolled_back"],
    })
      .notNull()
      .default("pending"),
    chunksTotal: integer("chunks_total").notNull().default(0),
    chunksDone: integer("chunks_done").notNull().default(0),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("model_migration_collection_uq").on(t.migrationId, t.collectionId)],
);

/**
 * Signing keys for Ladan's embedded OAuth authorization server (the ID-JAG
 * token endpoint, `src/lib/auth/as/`). One row per key; exactly one `active`
 * row signs new access tokens. Retired keys stay published in the local JWKS
 * (`/api/oauth/jwks`) until every token they signed has expired, then get
 * pruned by the rotation script (`scripts/rotate-as-key.ts`).
 *
 * The private key is a PKCS8 PEM wrapped with `encryptString` (AES-256-GCM
 * under APP_ENCRYPTION_KEY) — same at-rest posture as provider credentials.
 * The public half is stored as a plain JWK so the JWKS route never touches
 * the private material.
 */
export const asSigningKey = pgTable(
  "as_signing_key",
  {
    /** JWK `kid`, also the JWS header value on minted tokens (e.g. `es256-<random>`). */
    kid: text("kid").primaryKey(),
    alg: text("alg", { enum: ["ES256"] })
      .notNull()
      .default("ES256"),
    privateKeyEnc: bytea("private_key_enc").notNull(),
    publicJwk: jsonb("public_jwk").$type<Record<string, unknown>>().notNull(),
    status: text("status", { enum: ["active", "retired"] })
      .notNull()
      .default("active"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("as_signing_key_one_active")
      .on(t.status)
      .where(sql`${t.status} = 'active'`),
  ],
);

/**
 * API key (the **Access grant**): a first-class bearer credential operators
 * minted by a service when it publishes a channel, and inspected on the service
 * page's Technical details panel or `/services/matrix`. THE access object — a grant's
 * reach is its `surfaces` (where the bearer is valid) intersected with its
 * collection ceiling (`api_key_collection`), capability ceiling
 * (`capabilityScope`), and the end-user plane. Endpoints carry no per-grant
 * access decisions: any `api_key`-mode endpoint accepts any grant whose
 * surfaces include `mcp`, narrowed by the grant's own scope.
 *
 * Lookup is two-stage: `tokenLookupPrefix` (first 12 chars of cleartext) is
 * an indexed equality probe; the surviving candidate row is then argon2-
 * verified against `tokenHash`. A candidate matching no prefix is rejected
 * with no argon2 work.
 *
 * Revocation is soft (`revokedAt`) so audit history stays tied to a key
 * even after it stops working. Rotation overwrites `tokenHash` /
 * `tokenPreview` / `tokenLookupPrefix` atomically; the old cleartext stops
 * verifying on the next request.
 */
export const apiKey = pgTable(
  "api_key",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull(),
    tokenPreview: text("token_preview").notNull(),
    tokenLookupPrefix: text("token_lookup_prefix").notNull(),
    /**
     * Where this grant's bearer is valid — a set, not an enum (a grant can
     * serve MCP and REST at once). `provisioning` and `chat` are exclusive,
     * enforced at the command layer. See `src/lib/auth/surfaces.ts`.
     */
    surfaces: jsonb("surfaces").$type<ApiKeySurface[]>().notNull().default(["mcp", "rest"]),
    /**
     * Capability ceiling — the bundles (`knowledge`, `file_workbench`, …) this
     * key may exercise. `null` ⇒ all implicit capabilities (unscoped key) but
     * never the explicit-only control planes (`management`, `openwebui_admin`),
     * which require literal membership. Composes with `api_key_collection`
     * (the collection axis) at request build time. Lean jsonb — a small fixed
     * enum with no FK. See `src/lib/mcp/tools/capabilities.ts`.
     */
    capabilityScope: jsonb("capability_scope").$type<Capability[] | null>(),
    /**
     * Collection-axis tri-state. `api_key_collection` alone cannot tell "this
     * grant reaches everything" from "this grant reaches nothing" — both are
     * zero rows. This flag disambiguates:
     *   - `true`  ⇒ unrestricted: every collection, now and future.
     *   - `false` ⇒ the ceiling IS the `api_key_collection` rows, including
     *     the empty set (a collection-less service reaches no corpus at all).
     * A service published without durable knowledge (an ephemeral file-analysis
     * service) mints `false` with zero rows, which must never widen to "all".
     * See `src/lib/auth/api-keys.ts` and docs/access-model.md.
     */
    collectionsUnrestricted: boolean("collections_unrestricted").notNull().default(false),
    /**
     * Content-tag slice of the knowledge axis (avgränsning): controlled-
     * vocabulary keys the grant's retrieval is limited to, ANY-of, matched on
     * the document OR its owning source. `NULL` ⇒ no slice (the whole reachable
     * corpus — the default and the common case). Composes WITH the collection
     * ceiling: reach = collections ∩ tag slice. Threaded as the `tags` ceiling
     * on every tag-capable retrieval tool (`stampToolDefTagCeiling`), where the
     * caller's `filters.tags` may only narrow within it. An empty array is
     * normalized to NULL at the write path — "empty slice" (reach nothing) is
     * expressed on the collection axis, not here.
     */
    knowledgeTags: text("knowledge_tags").array(),
    /**
     * Who minted this grant — the grouping axis on the access matrix.
     * Free text owned by the minting path, never branched on by core
     * `api_keys`: `manual` (operator UI/REST/MCP, the default), `eneo`,
     * `openwebui`. New integrations introduce their own constant. Backs the
     * origin facet + a `groupBy=origin` view.
     */
    origin: text("origin").notNull().default("manual"),
    /**
     * Single-valued grouping bucket — the parent object this grant belongs to
     * (an Eneo assistant/space, an OpenWebUI/Eneo connection label). `null` ⇒
     * "Ungrouped". Set by the minting path and editable by the operator; it is
     * the primary collapsible-group axis in the list. Freeform multi-value
     * tags live separately in `resource_tag` (`resourceType='api_key'`).
     */
    groupLabel: text("group_label"),
    // ---- End-user (subject) plane: ABAC bindings ----
    // A grant is the integration credential; the ABAC bindings
    // (`api_key_user_binding`) narrow WHICH collections a verified end-user
    // behind that integration reaches. Claim-based — the end-user need not
    // exist as a Ladan row. Driven by the OAuth-verified JWT identity on
    // `oauth`-mode endpoints (see `mcp_server.grant_id`). See
    // src/lib/auth/identity/bindings.ts.
    //
    /**
     * What an end-user whose role/group matches NO `api_key_user_binding` row
     * gets, when this grant has bindings at all (ABAC active):
     *   - `none`    — no collections (least privilege; the default).
     *   - `ceiling` — the grant's own collection ceiling (bindings only *add*
     *     access for mapped users, never restrict the unmapped).
     * Ignored when the grant has no bindings.
     */
    unmappedUserAccess: text("unmapped_user_access", { enum: ["none", "ceiling"] })
      .notNull()
      .default("none"),
    /**
     * Lineage: the grant this one was DUPLICATED from (null for originals). A
     * clone copies the source's config but gets its own fresh token, so existing
     * consumers of the source are never disturbed. The pointer relates the family
     * for transparency ("copied from X" / "N copies") and a future batch update.
     * `set null` on delete — removing a source orphans its copies, never deletes
     * them. See `@/lib/commands/api-keys` `duplicateApiKeyCommand`.
     */
    derivedFromApiKeyId: uuid("derived_from_api_key_id").references((): AnyPgColumn => apiKey.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    index("api_key_lookup_prefix_idx").on(t.tokenLookupPrefix),
    index("api_key_origin_idx").on(t.origin),
    // Backs both the group GROUP BY and the in-group ORDER BY created_at DESC.
    index("api_key_group_label_created_idx").on(t.groupLabel, t.createdAt.desc()),
    // A grant with no surfaces would be a credential valid nowhere — reject.
    check("api_key_surfaces_nonempty", sql`jsonb_array_length(${t.surfaces}) > 0`),
  ],
);

/**
 * Collection ceiling for a key — the set of Collections a key's retrieval tools
 * may reach. Rows present ⇒ the key is restricted to exactly these collections
 * (retrieval configs are intersected with this set at request build time, and a
 * tool clamped to zero collections is dropped). **Absent ⇒ unrestricted.**
 */
export const apiKeyCollection = pgTable(
  "api_key_collection",
  {
    apiKeyId: uuid("api_key_id")
      .references(() => apiKey.id, { onDelete: "cascade" })
      .notNull(),
    collectionId: uuid("collection_id")
      .references(() => collection.id, { onDelete: "cascade" })
      .notNull(),
  },
  (t) => [primaryKey({ columns: [t.apiKeyId, t.collectionId] })],
);

/**
 * ABAC bindings for a grant (the end-user plane): map a forwarded/verified
 * end-user `role` or `group` claim value to a collection `tagKey`. At request
 * time the subject's roles ∪ groups select the matching bindings; the union of
 * their `tagKey`s resolves (via `resource_tag`, `resourceType='collection'`) to
 * a collection set that is **intersected** with the grant's own ceiling. Pure
 * narrowing — bindings can never widen a grant past its ceiling. Absent ⇒ ABAC
 * inactive (every authorized end-user sees the full grant ceiling).
 */
export const apiKeyUserBinding = pgTable(
  "api_key_user_binding",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    apiKeyId: uuid("api_key_id")
      .references(() => apiKey.id, { onDelete: "cascade" })
      .notNull(),
    /** Which claim dimension this binding matches on. */
    claimType: text("claim_type", { enum: ["role", "group"] }).notNull(),
    /** The role/group value to match (exact, case-insensitive at eval time). */
    claimValue: text("claim_value").notNull(),
    /** The collection `resource_tag.key` this binding grants access to. */
    tagKey: text("tag_key").notNull(),
  },
  (t) => [
    uniqueIndex("api_key_user_binding_uq").on(t.apiKeyId, t.claimType, t.claimValue, t.tagKey),
    index("api_key_user_binding_key_idx").on(t.apiKeyId),
  ],
);

export const crawlSource = pgTable(
  "crawl_source",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    url: text("url").notNull().unique(),
    crawlType: text("crawl_type", {
      enum: ["crawl", "sitemap", "open_eplatform", "feed", "dcat"],
    }).notNull(),
    depth: integer("depth").notNull(),
    crawlScope: text("crawl_scope", { enum: ["depth_limited", "path_prefix"] })
      .notNull()
      .default("path_prefix"),
    httpAuthUser: text("http_auth_user"),
    httpAuthPassEncrypted: bytea("http_auth_pass_encrypted"),
    /**
     * Bearer token for protected catalogs/feeds (dcat sources; none of the
     * DCAT/LDES specs define auth, so it's plain HTTP). AES-GCM via
     * `encryptString`, like `http_auth_pass_encrypted`. Takes precedence over
     * Basic when both are set.
     */
    httpAuthBearerEncrypted: bytea("http_auth_bearer_encrypted"),
    /**
     * Per-source refresh cadence, in minutes. The sweep schedules the next run
     * `refreshIntervalMinutes` after each terminal outcome (with jitter).
     * Clamped at the service layer to [5, 43200] — five minutes to thirty days.
     */
    refreshIntervalMinutes: integer("refresh_interval_minutes").notNull().default(1440),
    /**
     * Per-source crawl rate cap, in requests per minute. NULL means "use the
     * deployment default" (`CRAWL_RATE_INITIAL` on the first crawl,
     * `CRAWL_RATE_REFRESH` thereafter). Set a low value for hosts that lock
     * out aggressive clients. A robots.txt `Crawl-delay` still applies on top
     * (the effective rate is the lower of the two).
     */
    maxRequestsPerMinute: integer("max_requests_per_minute"),
    /**
     * Minimum gap between two requests to this host, in seconds. Maps to
     * Crawlee's `sameDomainDelaySecs`. NULL/0 means no enforced gap (spacing
     * then comes only from the rate cap). The politeness knob for touchy sites.
     */
    requestDelaySeconds: integer("request_delay_seconds"),
    /**
     * Snapshot of the most recent robots.txt evaluation — null before the
     * first crawl or manual sync. Written on every run and by the manual
     * "sync robots.txt" action. Lets the Source detail page show what
     * robots.txt declares (Crawl-delay, declared sitemaps, whether the seed
     * is allowed) and how we act on it, without re-fetching on each view.
     */
    robotsState: jsonb("robots_state").$type<RobotsSnapshot>(),
    /**
     * When the sweep should pick this source up next. Updated on every terminal
     * `crawl_run` outcome (success OR exhausted-failure) to
     * `NOW() + interval '1 minute' * refresh_interval_minutes + random_jitter(0, 30min)`.
     * Indexed for the sweep's `WHERE next_refresh_at <= NOW()` scan.
     */
    nextRefreshAt: timestamp("next_refresh_at", { withTimezone: true }).notNull(),
    indexLinkedFiles: boolean("index_linked_files").notNull().default(false),
    /**
     * Opt-in: linked tabular files (csv/xlsx) become collection-owned dataset
     * files (`uploaded_file` + tabular ingest, queryable via query_dataset)
     * instead of being skipped. Separate from `indexLinkedFiles` because
     * datasets are SQL-exposable to grants — a deliberate consent gate, same
     * spirit as the billed-transcription opt-in.
     */
    indexLinkedDatasets: boolean("index_linked_datasets").notNull().default(false),
    excludeUrlPatterns: jsonb("exclude_url_patterns").$type<string[]>().notNull().default([]),
    paused: boolean("paused").notNull().default(false),
    /**
     * Whether the refresh sweep auto-re-crawls this source on its
     * `refreshIntervalMinutes` cadence. `false` makes the source manual: it is
     * only ever crawled on demand via "Index now" (`refreshIntervalMinutes` and
     * `nextRefreshAt` are retained but ignored). The sweep filters on this.
     */
    autoRefresh: boolean("auto_refresh").notNull().default(true),
    /**
     * Cached state from the most recent sitemap fetch — null before the
     * first run, present after. Carries the whole-index hash (used for the
     * "no changes since last refresh" short-circuit), per-sub-sitemap
     * state (used to skip refetching unchanged sub-sitemaps), the most
     * recent load error if any, and `lastSuccessAt` so the source detail
     * UI can show "last sitemap fetch: X minutes ago" alongside the
     * crawl-run timeline. Replaces the older flat `sitemap_hash` +
     * `sitemap_url_count` columns; everything sitemap-related now lives
     * here so the UI can render a single health view without joining or
     * computing in app code.
     */
    sitemapState: jsonb("sitemap_state").$type<{
      hash: string;
      urlCount: number;
      subStates: Record<
        string,
        {
          lastmod: string | null;
          urlCount: number;
          hash: string;
        }
      >;
      lastError: {
        at: string;
        location: string;
        message: string;
      } | null;
      lastSuccessAt: string | null;
      /**
       * Per-disposition counts over the most recent sitemap load — what
       * the operator-facing "why aren't all URLs indexed?" breakdown is
       * rendered from. Optional on old rows that pre-date this field;
       * populated on every subsequent run.
       *
       *  - `html`: URLs in seed scope and HTML — these get enqueued.
       *  - `outOfScope`: URLs the sitemap lists but `isInSeedScope` rejects
       *    (different host or below seed path).
       *  - `nonHtmlByExt`: extension → count for URLs filtered by
       *    `isNonHtmlUrl`. Surfaces the typical asset bloat (images, PDFs)
       *    and helps the UI decide when to suggest `index_linked_files=true`.
       */
      disposition?: {
        html: number;
        outOfScope: number;
        nonHtmlByExt: Record<string, number>;
      };
    } | null>(),
    /**
     * DCAT consumer sync state (`crawl_type = 'dcat'` only): detected stream
     * kind, catalog-level conditional-GET hints, feed cursor, aux-entity
     * cache. Same per-source jsonb pattern as `sitemap_state`. See
     * `src/lib/dcat/consumer/types.ts`.
     */
    dcatState: jsonb("dcat_state").$type<DcatState | null>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("crawl_source_next_refresh_at_idx").on(t.nextRefreshAt)],
);

export const collectionSource = pgTable(
  "collection_source",
  {
    collectionId: uuid("collection_id")
      .references(() => collection.id, { onDelete: "cascade" })
      .notNull(),
    crawlSourceId: uuid("crawl_source_id")
      .references(() => crawlSource.id, { onDelete: "cascade" })
      .notNull(),
    /**
     * Sub-scope boundary. `NULL` = the crawl feeds this collection whole-site
     * (the default). When set, it is a normalized `origin + pathname` URL and
     * the link only ingests the parent crawl's pages under that prefix —
     * letting a narrower collection reuse an already-crawled site without a
     * second fetch. Compared against page URLs with `isInSeedScope`.
     */
    pathPrefix: text("path_prefix"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.collectionId, t.crawlSourceId] })],
);

/**
 * In-scope HTML URLs from a sitemap crawl's last sitemap load. Persisted so a
 * sub-scope's coverage count ("N pages in the sitemap under your prefix") is an
 * instant indexed prefix-count instead of re-fetching the whole site sitemap in
 * the add-source dialog. Replaced wholesale each sitemap run.
 */
export const sitemapUrl = pgTable(
  "sitemap_url",
  {
    crawlSourceId: uuid("crawl_source_id")
      .references(() => crawlSource.id, { onDelete: "cascade" })
      .notNull(),
    url: text("url").notNull(),
  },
  // Composite PK doubles as the (crawl_source_id, url) btree the prefix count
  // filters on — `crawl_source_id` narrows first, then LIKE within that source.
  (t) => [primaryKey({ columns: [t.crawlSourceId, t.url] })],
);

/**
 * First-class source registry for every way content enters a Collection.
 * Existing crawler sources are still stored in `crawl_source` while the
 * generic layer lands; push/webhook sources use this table directly. The
 * optional `crawlSourceId` bridge lets UI/API code describe old web sources
 * through the same source vocabulary without rewriting the crawler in one
 * step.
 */
export const dataSource = pgTable(
  "data_source",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    collectionId: uuid("collection_id")
      .references(() => collection.id, { onDelete: "cascade" })
      .notNull(),
    kind: text("kind", {
      enum: ["web", "manual_upload", "push", "dataset", "curated"],
    }).notNull(),
    /**
     * Provenance / integrity tier — the source of truth for how trustworthy
     * this source's content is, denormalized onto every `source_document` it
     * owns (see `src/lib/authority/tiers.ts`). Operator-settable; catalog
     * connectors seed their declared tier on install. Defaults to `draft` so
     * nothing is trusted until elevated.
     */
    authorityTier: text("authority_tier", { enum: AUTHORITY_TIER_VALUES })
      .notNull()
      .default("unverified"),
    /**
     * Confidentiality / sensitivity tier — the source of truth for how secret
     * this source's content is, denormalized onto every `source_document` it
     * owns (see `src/lib/confidentiality/levels.ts`). The Bell-LaPadula dual of
     * `authority_tier`: it gates which models may process the content, not what
     * surfaces. Operator-settable; seeded by source kind on create. Defaults to
     * `public` so an unlabelled source never blocks a model on its own.
     */
    sensitivity: text("sensitivity", { enum: SENSITIVITY_LEVEL_VALUES })
      .notNull()
      .default("public"),
    name: text("name").notNull(),
    /**
     * Stable identifier within the collection, set at create for every kind
     * (push/dataset slugify the name, web slugifies the URL hostname,
     * manual uploads use the fixed `manual-uploads`). Used for
     * operator-friendly URLs/copy.
     */
    slug: text("slug").notNull(),
    crawlSourceId: uuid("crawl_source_id").references(() => crawlSource.id, {
      onDelete: "cascade",
    }),
    /**
     * Per-kind settings. Dataset sources carry their provider config here:
     * `{ catalogEntryId, provider, municipalityCodes, kpiGroupIds,
     * refreshIntervalMinutes }` — see `src/lib/source-catalog/providers/`.
     */
    config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
    /**
     * Push sources: when true, the document upsert/bulk/file endpoints return
     * 409 and the drain job leaves queued rows untouched until resume.
     * Dataset sources: the refresh sweep skips paused rows. Web/manual_upload
     * sources ignore it.
     */
    paused: boolean("paused").notNull().default(false),
    /**
     * Dataset sources only: when the next scheduled pull is due. Scanned by
     * the 1-minute refresh sweep (same cadence shape as
     * `crawl_source.next_refresh_at`); bumped to `now() + interval + jitter`
     * after every pull, success or failure. Null for other kinds.
     */
    nextRefreshAt: timestamp("next_refresh_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("data_source_collection_slug_uq").on(t.collectionId, t.slug),
    uniqueIndex("data_source_crawl_source_uq")
      .on(t.collectionId, t.crawlSourceId)
      .where(sql`${t.crawlSourceId} IS NOT NULL`),
    index("data_source_collection_idx").on(t.collectionId),
    index("data_source_kind_idx").on(t.kind),
    // The refresh sweep's scan: due, unpaused dataset sources only.
    index("data_source_dataset_due_idx")
      .on(t.nextRefreshAt)
      .where(sql`${t.kind} = 'dataset' AND ${t.nextRefreshAt} IS NOT NULL AND NOT ${t.paused}`),
  ],
);

/**
 * Normalized content item for source-backed documents. Crawler/cache tables
 * may still own fetch history and storage-specific details, but indexed
 * collection content is represented here before it becomes chunks/search/MCP
 * output. Relations between source documents model things like crawled files
 * attached to a web page.
 */
export const sourceDocument = pgTable(
  "source_document",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    dataSourceId: uuid("data_source_id")
      .references(() => dataSource.id, { onDelete: "cascade" })
      .notNull(),
    collectionId: uuid("collection_id")
      .references(() => collection.id, { onDelete: "cascade" })
      .notNull(),
    kind: text("kind", {
      enum: ["e_service", "web_page", "file", "manual_upload", "push", "feed_entry", "curated"],
    })
      .notNull()
      .default("push"),
    /**
     * Denormalized provenance tier (see `src/lib/authority/tiers.ts`). Inherits
     * the owning `data_source.authority_tier` at write time, but operator-
     * provided content (file uploads, curated docs via OKF `integrity`) may set
     * a per-document value. Filtered by the retrieval floor on the `sd` alias,
     * exactly like `effective_date`/`path_text`. NOT part of `index_hash`/
     * `content_hash`, so re-tiering never triggers a re-embed.
     */
    authorityTier: text("authority_tier", { enum: AUTHORITY_TIER_VALUES })
      .notNull()
      .default("unverified"),
    /**
     * Denormalized confidentiality tier (see
     * `src/lib/confidentiality/levels.ts`). Inherits the owning
     * `data_source.sensitivity` at write time; uploads carry their own per-file
     * value. Gates which models may process this document (the egress ceiling),
     * the Bell-LaPadula dual of `authority_tier`. NOT part of
     * `index_hash`/`content_hash`, so re-labelling never re-embeds.
     */
    sensitivity: text("sensitivity", { enum: SENSITIVITY_LEVEL_VALUES })
      .notNull()
      .default("public"),
    externalId: text("external_id").notNull(),
    title: text("title"),
    uri: text("uri"),
    /**
     * Ancestor folder chain for hierarchical sources (e.g. a SharePoint
     * library), root-first, EXCLUDING the document's own title. `NULL`/`{}` =
     * root. `uri` stays the document's real URL; this is the breadcrumb only.
     * Stored flat and reconstructed into a tree at read time — Ladan never
     * nests collections. Deliberately NOT part of `index_hash`, so a folder
     * move/rename rewrites the row in place without re-chunking/re-embedding.
     */
    path: text("path").array(),
    /**
     * Query key for subtree-prefix scans and folder grouping: `path` segments
     * joined by US (`\x1f`, unreachable in a folder name) and wrapped in
     * leading + trailing sentinels, so `path_text LIKE E'\x1fA\x1fB\x1f%'` is
     * an unambiguous "B and below" with no segment-boundary false positives.
     * Written by the app at upsert time via `pathTextOf` (not a generated
     * column — pg's `array_to_string` is only STABLE, which a generated column
     * rejects). `NULL` on non-push rows that have no folder path. Read only
     * through raw `sql`; `pathPrefixLike` builds matching patterns.
     */
    pathText: text("path_text"),
    mimeType: text("mime_type").notNull().default("text/plain"),
    rawText: text("raw_text").notNull(),
    /**
     * Masked variant of `raw_text` (PII_MASK_KINDS placeholders applied, see
     * src/lib/pii/scan.ts). NULL when masking changed nothing — most rows.
     * `raw_text` stays the unmodified original so masking can be rebuilt
     * retroactively (`bun run pii:remask`). Index-derived artifacts (chunks,
     * embeddings) and LLM-facing reads use COALESCE(masked_text, raw_text)
     * (`indexedTextSql`); the operator preview reads the original.
     */
    maskedText: text("masked_text"),
    /**
     * Canonical key of the PII_MASK_KINDS config `masked_text` was computed
     * under (`maskConfigKey`, e.g. "personnummer,samordningsnummer"; "" =
     * masking off). NULL = row predates masking. The remask job's candidate
     * filter: rows whose key differs from the current config need rework,
     * everything else is skipped.
     */
    piiMaskConfig: text("pii_mask_config"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>(),
    /**
     * Full-row fingerprint over content AND presentational fields (title, uri,
     * path, metadata). Drives the upsert no-op short-circuit: an identical
     * re-push leaves the row untouched.
     */
    contentHash: bytea("content_hash").notNull(),
    /**
     * Fingerprint over only the inputs that change chunks/embeddings
     * (`mime_type` ‖ `raw_text`). When a re-push changes `content_hash` but not
     * `index_hash` (a folder move/rename/metadata edit) the row is rewritten
     * but keeps its `ready` status — no re-embed. `NULL` on legacy rows means
     * "unknown", so the next push reindexes them (NULL IS DISTINCT FROM any).
     */
    indexHash: bytea("index_hash"),
    // `pending` → raw row written by the push HTTP request, awaiting the
    // push drain job on the file-ingest worker. `indexing` → worker has claimed
    // it. `ready` → chunks written + reconcile-visible. `failed` → embed/chunk
    // threw. Crawl/file/manual_upload paths write `ready` directly and never
    // pass through pending/indexing; the default below only governs push inserts.
    status: text("status", { enum: ["pending", "indexing", "ready", "failed"] })
      .notNull()
      .default("pending"),
    error: text("error"),
    embeddingModelId: uuid("embedding_model_id")
      .references(() => embeddingModel.id)
      .notNull(),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }),
    etag: text("etag"),
    lastModified: text("last_modified"),
    /**
     * Normalized publish/creation date resolved by kravla from the page's own
     * date signals (JSON-LD, `article:*` meta, dcterms, `<time>`), or from
     * push metadata via the same cascade. Null when the document carries no
     * publish signal (uploaded files, most push docs).
     */
    publishedAt: timestamp("published_at", { withTimezone: true }),
    /**
     * Normalized content-modification date from the same cascade plus the
     * sitemap's per-URL `<lastmod>` (crawls) or the feed's `updated` (feeds).
     * The HTTP `Last-Modified` header never feeds this — `last_modified`
     * above stays a verbatim conditional-GET cache hint.
     */
    modifiedAt: timestamp("modified_at", { withTimezone: true }),
    /**
     * Which signal each resolved date came from (kravla `PageDateSources`,
     * e.g. `{"publishedAt": "json-ld", "modifiedAt": "sitemap-lastmod"}`).
     * Null when both dates are null. Kept for downstream trust weighting.
     */
    dateSources: jsonb("date_sources").$type<PageDateSources>(),
    lastSeenCrawlRunId: uuid("last_seen_crawl_run_id"),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    indexedAt: timestamp("indexed_at", { withTimezone: true }),
    /**
     * Sortable/filterable content date — `modified_at`, then `published_at`,
     * falling back to the write time. Computed at write time by the persist
     * paths (src/lib/indexer/persistence.ts, src/lib/data-sources/documents.ts).
     * Backs the temporal `search_knowledge` filter and the recent-changes
     * feed; unlike the jsonb date strings it's indexable. Never null on a
     * fresh write.
     */
    effectiveDate: timestamp("effective_date", { withTimezone: true }).notNull(),
    /**
     * Programmatic personal-data scan result (src/lib/pii/scan.ts): unique-match
     * counts per kind, e.g. `{"personnummer": 2, "email": 5}`, EXCLUDING
     * safe-listed values (`pii_safe_value`) — a document whose only matches
     * are safe counts as clean. `{}` = scanned and clean. `NULL` = written
     * before the scan existed (the backfill cursor, see `bun run pii:backfill`).
     */
    piiCounts: jsonb("pii_counts").$type<PiiCounts>(),
    /**
     * The canonical unique matched values per kind, e.g.
     * `{"email": ["kontakt@example.se"], "personnummer": ["19121212-1212"]}` —
     * the per-document slice of the PII register (Compliance UI, safe-list
     * resync). Always the RAW scan result including safe-listed values, so a
     * safe-list removal can find affected documents via the `@>` containment
     * probe (GIN-indexed below). `{}` = scanned and clean, `NULL` = predates
     * the register (backfill cursor). See docs/personal-data.md for why the
     * values are stored at all.
     */
    piiMatches: jsonb("pii_matches").$type<PiiMatches>(),
    piiScannedAt: timestamp("pii_scanned_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("source_document_source_external_uq").on(t.dataSourceId, t.externalId),
    // Backs the "documents containing personal data" listings. Partial: most
    // rows are clean, so the index stays tiny.
    index("source_document_pii_idx")
      .on(t.collectionId)
      .where(sql`pii_counts IS NOT NULL AND pii_counts <> '{}'::jsonb`),
    // Backs the register's "documents containing identifier X" containment
    // probe (`pii_matches @> '{"email": ["..."]}'`) — both the Compliance
    // drill-down and the safe-list resync. `jsonb_path_ops` because the only
    // operator we run is `@>`; partial because most rows are clean.
    index("source_document_pii_matches_gin")
      .using("gin", t.piiMatches.op("jsonb_path_ops"))
      .where(sql`pii_matches IS NOT NULL AND pii_matches <> '{}'::jsonb`),
    // Backs the caller-supplied `filters.metadata` containment probe
    // (`metadata @> '{"department": "miljö"}'`) in search/browse. Same shape as
    // the PII register index above: `jsonb_path_ops` because `@>` is the only
    // operator, partial because many rows carry no metadata.
    index("source_document_metadata_gin")
      .using("gin", t.metadata.op("jsonb_path_ops"))
      .where(sql`metadata IS NOT NULL`),
    index("source_document_collection_status_idx").on(t.collectionId, t.status),
    index("source_document_data_source_idx").on(t.dataSourceId),
    index("source_document_seen_run_idx").on(t.dataSourceId, t.lastSeenCrawlRunId),
    index("source_document_effective_date_idx").on(t.collectionId, t.effectiveDate),
    index("source_document_authority_tier_idx").on(t.collectionId, t.authorityTier),
    index("source_document_sensitivity_idx").on(t.collectionId, t.sensitivity),
    // Hot path for the push drain job's claim query. Partial predicate keeps it
    // tiny even with hundreds of thousands of `ready` rows; `createdAt` gives
    // FIFO drain order.
    index("source_document_pending_idx")
      .on(t.dataSourceId, t.createdAt)
      .where(sql`status = 'pending'`),
    // Subtree-prefix scans (`path_text LIKE E'\x1f…\x1f%'`) for folder-scoped
    // search/browse. `text_pattern_ops` makes the btree usable for LIKE
    // prefixes; scoped by data source so each source's tree stays tight.
    index("source_document_path_prefix_idx").on(t.dataSourceId, t.pathText.op("text_pattern_ops")),
  ],
);

export const sourceDocumentRelation = pgTable(
  "source_document_relation",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    parentDocumentId: uuid("parent_document_id")
      .references(() => sourceDocument.id, { onDelete: "cascade" })
      .notNull(),
    childDocumentId: uuid("child_document_id")
      .references(() => sourceDocument.id, { onDelete: "cascade" })
      .notNull(),
    relationType: text("relation_type", {
      enum: ["attachment", "linked_from", "derived_from", "canonical_of", "supersedes", "related"],
    }).notNull(),
    metadata: jsonb("metadata").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("source_document_relation_uq").on(
      t.parentDocumentId,
      t.childDocumentId,
      t.relationType,
    ),
    index("source_document_relation_parent_idx").on(t.parentDocumentId),
    index("source_document_relation_child_idx").on(t.childDocumentId),
    index("source_document_relation_type_idx").on(t.relationType),
  ],
);

/**
 * DCAT change log — the event source for `/dcat/{slug}/feed`. One row per
 * content entity (latest event only): the feed's retention policy is
 * `ldes:LatestVersionSubset` with amount 1, so history beyond the newest
 * activity per entity is never served and never stored. Rows are upserted by
 * the content write paths (persistPage, push upsert, performUpload, deletes/
 * prunes); each upsert re-mints `id` from the sequence so activity IRIs
 * (`{entityIri}#activity-{id}`) stay unique per event.
 *
 * `collection_id` carries NO foreign key on purpose: delete tombstones must
 * survive the deletion of the rows (and, for a while, the collection) they
 * describe. `path` is the entity's virtual-filesystem path at event time so a
 * tombstone can still render its dataset IRI.
 */
export const dcatChange = pgTable(
  "dcat_change",
  {
    /** Activity id, re-minted on every upsert (see table doc). */
    id: bigserial("id", { mode: "number" }).notNull(),
    entityKind: text("entity_kind", { enum: ["document", "file"] }).notNull(),
    /** source_document.id or uploaded_file.id; no FK — tombstones outlive rows. */
    entityId: uuid("entity_id").notNull(),
    collectionId: uuid("collection_id").notNull(),
    dataSourceId: uuid("data_source_id"),
    op: text("op", { enum: ["create", "update", "delete"] }).notNull(),
    /** Virtual path at event time, relative to the collection (no slug prefix). */
    path: text("path").array().notNull(),
    /** Hex content hash at event time; null for deletes. */
    payloadHash: text("payload_hash"),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.entityKind, t.entityId] }),
    index("dcat_change_collection_at_idx").on(t.collectionId, t.at),
  ],
);

/**
 * Global PII safe list — identifiers the scan matches but the operator has
 * vetted as "not really personal data" (a shared mailbox like
 * kontakt@example.se, a documentation example personnummer). One deployment-
 * wide list; per-collection scoping can come later if a real need shows up.
 *
 * `value` is canonical (`canonicalizePiiValue` in src/lib/pii/scan.ts), the
 * same form `pii_matches` stores, so membership checks are exact string
 * equality. Effects of a row: the value stops counting toward `pii_counts`
 * (badges/filters) and `maskPii` leaves it readable in chunks and answers.
 * Mutations resync the affected documents via the pii-remask job — see
 * `resyncDocumentsForSafeValue` in src/lib/pii/safe-list.ts.
 */
export const piiSafeValue = pgTable(
  "pii_safe_value",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind", { enum: PII_KINDS }).notNull(),
    value: text("value").notNull(),
    /** Operator-facing motivation ("shared service mailbox"), shown in the UI. */
    comment: text("comment"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("pii_safe_value_kind_value_uq").on(t.kind, t.value)],
);

export const apiKeyDataSource = pgTable(
  "api_key_data_source",
  {
    apiKeyId: uuid("api_key_id")
      .references(() => apiKey.id, { onDelete: "cascade" })
      .notNull(),
    dataSourceId: uuid("data_source_id")
      .references(() => dataSource.id, { onDelete: "cascade" })
      .notNull(),
  },
  (t) => [primaryKey({ columns: [t.apiKeyId, t.dataSourceId] })],
);

/**
 * Records that a grant (`api_key`) has been provisioned to an integration target
 * — an OpenWebUI model today, an Eneo space later. The grant IS the bearer
 * installed in the target's tool server (provisioning rotates it to obtain
 * cleartext), so this table is the source of truth for:
 *   - display ("this grant is provisioned to model X on connection Y"),
 *   - the 1:1 guardrail (`unique(apiKeyId)` — a grant binds at most one target),
 *   - teardown ref-counting (`toolServerUrls`: an OpenWebUI tool-server entry is
 *     removed on unprovision only when no OTHER binding nor an `owui_config`
 *     pairing still references its URL).
 *
 * `connectionId` is a bare UUID (no FK) so the table stays vendor-neutral across
 * `openwebui_connection` / `eneo_connection`; the per-integration provisioner
 * owns the relationship. `childApiKeyId` is deliberately absent — there are no
 * child grants; the bound grant is the credential.
 */
export const grantTargetBinding = pgTable(
  "grant_target_binding",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    apiKeyId: uuid("api_key_id")
      .references(() => apiKey.id, { onDelete: "cascade" })
      .notNull(),
    targetType: text("target_type", { enum: ["openwebui", "eneo"] }).notNull(),
    connectionId: uuid("connection_id").notNull(),
    /** The target's id within the integration (OpenWebUI model id / Eneo space id). */
    targetRef: text("target_ref").notNull(),
    /** The Ladan MCP endpoint URLs registered for this grant, for teardown ref-counting. */
    toolServerUrls: jsonb("tool_server_urls").$type<string[]>().notNull().default([]),
    /**
     * True when Ladan CREATED the target model during provisioning (vs binding to a
     * pre-existing one). On unprovision we DISABLE a Ladan-created model (hide it
     * from the picker so users don't hit a tool-less, broken model) — never delete
     * it, so any customizations the operator added in the integration survive. An
     * operator's pre-existing model is only unbound, never disabled.
     */
    modelCreated: boolean("model_created").notNull().default(false),
    /**
     * Vendor-specific provisioning state the generic columns can't hold. Null for
     * OpenWebUI (its `targetRef` + `toolServerUrls` + `modelCreated` are enough).
     * Eneo stores `{ spaceId, assistantId?, eneoServerIds, spaceCreated, assistantCreated }`
     * here so teardown can detach + delete exactly what it provisioned.
     */
    targetMeta: jsonb("target_meta").$type<GrantTargetMeta | null>(),
    /**
     * Fingerprint of the grant-derived inputs that shaped the LAST push downstream
     * (the resolved tool-server endpoints, effective tool kinds, and — for
     * OpenWebUI — the steering prompt + grounded starter chips). Recomputing it
     * from the grant's CURRENT state and comparing reveals drift: when it differs,
     * the downstream target is stale and the grant page offers a one-click sync.
     * Null for bindings recorded before fingerprinting existed (treated as stale).
     * See `@/lib/grants/provision-fingerprint`.
     */
    provisionedFingerprint: text("provisioned_fingerprint"),
    /**
     * The STRUCTURED canonical the fingerprint hashes — the same grant-derived
     * inputs (endpoints, tool kinds, steering, OWUI chips) captured at the last
     * push. Stored alongside the hash so the grant page can diff it against the
     * grant's current state and show the operator EXACTLY what a re-sync would
     * change. Null for bindings recorded before snapshots existed (the page then
     * shows "details available after the next sync"). See
     * `@/lib/grants/provision-fingerprint`.
     */
    provisionedSnapshot: jsonb("provisioned_snapshot").$type<GrantProvisionSnapshot | null>(),
    /**
     * Last read of the DESTINATION — a different axis from the fingerprint above.
     * The fingerprint answers "have we changed since the push"; this answers "is
     * what we pushed still there". Detaching Ladan's MCP server in the vendor's
     * own UI moves this and leaves the fingerprint untouched, which is exactly
     * why both are stored. Cached because the read is a network call the service
     * page cannot afford on every render. See `src/lib/integrations/upstream-status.ts`.
     */
    upstreamState: text("upstream_state", { enum: UPSTREAM_STATES }).notNull().default("unknown"),
    /** Short vendor specifics for the operator (an id we looked for). Never a raw body. */
    upstreamDetail: text("upstream_detail"),
    upstreamCheckedAt: timestamp("upstream_checked_at", { withTimezone: true }),
    /**
     * How far the last extra-attachments sweep could see. The findings
     * themselves live as `channel_enablement` rows (origin `discovered` /
     * `adopted`) — this column keeps only the honesty stats ("swept N spaces,
     * truncated") so a clean verdict never overclaims. Written by the explicit
     * re-check's sweep, never by the render-path probe.
     */
    upstreamExtra: jsonb("upstream_extra").$type<UpstreamSweepStats | null>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("grant_target_binding_api_key_uq").on(t.apiKeyId)],
);

/**
 * The structured snapshot stored in `grant_target_binding.provisioned_snapshot`:
 * the canonical, pre-hash inputs of the last downstream push. Mirrors the
 * `ProvisionCanonical` shape in `@/lib/grants/provision-fingerprint` (defined here
 * to keep schema.ts at the bottom of the import graph). `steering` is present for
 * both integrations; `chips` only for OpenWebUI.
 */
export type GrantProvisionSnapshot = {
  /** Snapshot format. v2 replaced the endpoint list with the single channel. */
  v: number;
  type: "openwebui" | "eneo";
  /**
   * The one runtime endpoint the push installs — a service channel's derived
   * surface. v1 stored a LIST of configured endpoints resolved from the grant's
   * collections; every v1 fingerprint therefore reads stale after the pivot,
   * which is the correct signal (the installed URL really did change).
   */
  channel: {
    ref: string;
    url: string;
    name: string;
    /**
     * How callers authenticate there — decides bearer vs SSO registration.
     * `none` never actually occurs in a stored snapshot (public channels are
     * never provisioned to a target); it is here so the type matches
     * `service_channel.credential_mode` verbatim.
     */
    credentialMode: "api_key" | "enterprise_oauth" | "none";
  };
  /** Collection slugs the channel's grant reaches. `null` ⇒ unrestricted. */
  collections: string[] | null;
  toolKinds: string[];
  steering?: string;
  chips?: string[];
};

/** Eneo-specific provisioning state stored in `grant_target_binding.target_meta`. */
export type GrantTargetMeta = {
  /** The Eneo space the grant's servers were enabled on (omitted ⇒ personal-chat only). */
  spaceId?: string;
  /** The space's display name at provision time (for the grant page; `targetRef` is the id). */
  spaceName?: string;
  /** The Eneo assistant the grant's tools were enabled on (omitted ⇒ space-level only). */
  assistantId?: string;
  /** The assistant's display name at provision time. */
  assistantName?: string;
  /** The Eneo MCP server ids Ladan registered for this grant (one per reachable endpoint). */
  eneoServerIds: string[];
  /** The Eneo tool ids enabled on the assistant — so teardown removes exactly ours. */
  toolIds?: string[];
  /** True when Ladan created the space during provisioning (vs binding to an existing one). */
  spaceCreated?: boolean;
  /** True when Ladan created the assistant during provisioning. */
  assistantCreated?: boolean;
  /**
   * Set when the channel is enabled on every user's personal chat through
   * Eneo's governance policy. `enabledByDefault` is the seed for each user's
   * own on/off toggle (Eneo's `is_default_enabled`).
   */
  personalChat?: { enabledByDefault: boolean };
};

/**
 * Generic operator/system tags for first-class resources. `resourceId` is a
 * polymorphic UUID pointing at the row named by `resourceType`; we deliberately
 * avoid FKs so the same table can tag collections, sources, MCP servers, and
 * future resources without one nullable FK column per resource kind. Cleanup
 * can happen opportunistically in service-layer deletes; orphan rows are
 * harmless if a new resource kind is added before its cleanup path exists.
 */
export const resourceTag = pgTable(
  "resource_tag",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    resourceType: text("resource_type", {
      enum: ["collection", "crawl_source", "data_source", "api_key", "service"],
    }).notNull(),
    resourceId: uuid("resource_id").notNull(),
    key: text("key").notNull(),
    label: text("label").notNull(),
    kind: text("kind", { enum: ["system", "user"] })
      .notNull()
      .default("user"),
    /**
     * What the tag is FOR, orthogonal to `kind` (who applied it). `content` tags
     * organize/filter the corpus and are governed by the controlled vocabulary
     * (`tag_vocabulary`). `domain` tags group collections for end-user ABAC
     * access scoping (`api_key_user_binding.tagKey`) and are kept out of every
     * content-tagging surface. Replaces the old `dept:` key-prefix convention.
     */
    scope: text("scope", { enum: ["content", "domain"] })
      .notNull()
      .default("content"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Scope is part of identity so a key can exist as both a content and a domain
    // tag on one resource without colliding.
    uniqueIndex("resource_tag_resource_key_uq").on(t.resourceType, t.resourceId, t.key, t.scope),
    index("resource_tag_resource_idx").on(t.resourceType, t.resourceId),
    index("resource_tag_key_idx").on(t.key),
  ],
);

/**
 * Controlled tag vocabulary — the operator-approved, finite set of canonical
 * tags. `resource_tag` holds the per-resource ASSIGNMENTS; this table holds the
 * allowed VALUES. AI-assisted tagging classifies resources against the
 * `approved` rows only, so the unique-tag count is bounded by this table's size
 * (the answer to free-form tag drift). `candidate` rows are AI suggestions
 * awaiting operator approval; only `approved` keys may be assigned.
 */
export const tagVocabulary = pgTable(
  "tag_vocabulary",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Canonical key — matches the `resource_tag.key` regex `^[a-z0-9][a-z0-9-]*$`, ≤60. */
    key: text("key").notNull(),
    /** Display label (Swedish-facing user content, not i18n chrome). */
    label: text("label").notNull(),
    /** One line describing the tag — steers the classifier and informs the operator. */
    description: text("description"),
    /** Optional light grouping so the vocabulary stays scannable. */
    facet: text("facet", { enum: ["topic", "content-type", "audience"] }),
    status: text("status", { enum: ["candidate", "approved"] })
      .notNull()
      .default("candidate"),
    /** Provenance of the entry: proposed by the helper model or added by hand. */
    source: text("source", { enum: ["ai", "operator"] })
      .notNull()
      .default("operator"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("tag_vocabulary_key_uq").on(t.key),
    index("tag_vocabulary_status_idx").on(t.status),
  ],
);

/**
 * Per-document content tags — the document-grain sibling of `resource_tag`.
 * A dedicated junction (real FK, cascade) instead of the polymorphic table:
 * documents number in the hundreds of thousands, so orphan rows and the
 * denormalized per-row label `resource_tag` tolerates would be real costs here.
 * Keys come from the controlled vocabulary (`tag_vocabulary`, `approved` only);
 * labels are resolved through it at read time. Deliberately OUTSIDE
 * `content_hash`/`index_hash` (like `authority_tier`), so retagging never
 * re-chunks or re-embeds. The search-time tag filter matches a document when
 * it or its owning source (`resource_tag` on `data_source`/`crawl_source`,
 * scope `content`) carries the key.
 */
export const sourceDocumentTag = pgTable(
  "source_document_tag",
  {
    sourceDocumentId: uuid("source_document_id")
      .references(() => sourceDocument.id, { onDelete: "cascade" })
      .notNull(),
    /** Canonical vocabulary key — same regex as `resource_tag.key`. */
    key: text("key").notNull(),
    /** Who applied it: a pipeline (`system`: push payloads, curated frontmatter) or an operator (`user`). */
    kind: text("kind", { enum: ["system", "user"] })
      .notNull()
      .default("user"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.sourceDocumentId, t.key] }),
    // Backs the search-time `key = ANY(...)` EXISTS probe and per-tag match counts.
    index("source_document_tag_key_idx").on(t.key, t.sourceDocumentId),
  ],
);

export const crawlRun = pgTable(
  "crawl_run",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    crawlSourceId: uuid("crawl_source_id")
      .references(() => crawlSource.id, { onDelete: "cascade" })
      .notNull(),
    status: text("status", {
      enum: ["queued", "running", "completed", "failed", "cancelled"],
    }).notNull(),
    pagesCount: integer("pages_count").notNull().default(0),
    pagesToCrawl: integer("pages_to_crawl"),
    filesEnqueued: integer("files_enqueued").notNull().default(0),
    /**
     * Per-file ingest outcomes, written by the async file-ingest worker as each
     * linked file finishes — so these climb *after* the run flips to
     * `completed` (files are processed off-queue, post-crawl). `files_new` is
     * what the "Nya filer" column shows; `files_enqueued` stays the immediate
     * count of jobs queued, the eventual denominator of new+updated+unchanged.
     */
    filesNew: integer("files_new").notNull().default(0),
    filesUpdated: integer("files_updated").notNull().default(0),
    filesUnchanged: integer("files_unchanged").notNull().default(0),
    /**
     * URLs we declined to ingest because the response Content-Type didn't
     * match what the URL/sitemap context implied — e.g. a sitemap entry that
     * looks HTML by extension but serves PDF, or (future) a `.pdf` anchor
     * that returns a soft-404 HTML page. Honest skips, not failures: never
     * factored into `termination_reason`.
     */
    skippedByContentType: integer("skipped_by_content_type").notNull().default(0),
    skippedByRobots: integer("skipped_by_robots").notNull().default(0),
    /** Linked tabular files (csv/xlsx) enqueued as dataset upserts this run. */
    datasetsEnqueued: integer("datasets_enqueued").notNull().default(0),
    /**
     * Linked tabular files discovered but NOT ingested because the source's
     * `index_linked_datasets` opt-in is off. Surfaced on the source detail so
     * the operator learns the toggle exists instead of the files vanishing
     * into a worker log line.
     */
    datasetsSkipped: integer("datasets_skipped").notNull().default(0),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    terminationReason: text("termination_reason"),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("crawl_run_created_at_idx").on(t.createdAt),
    uniqueIndex("crawl_run_one_active_per_source")
      .on(t.crawlSourceId)
      .where(sql`${t.status} IN ('queued', 'running')`),
  ],
);

/**
 * A server-minted workspace: the cross-call scope for MCP session files
 * (file-workbench, audio, tabular). Follows the MCP 2026-07-28 / SEP-2567
 * pattern — the server mints an explicit handle (`ws_<uuid>`), returns it in
 * tool results, and accepts it back as an ordinary `workspace_id` tool
 * argument, so cross-turn state survives clients that open a fresh protocol
 * session per completion.
 *
 * A handle alone never grants access: resolution re-checks the surface
 * (`mcp_server_id`) and, when bindings are present, the caller — a
 * forwarded end-user identity (`principal_key`) or the authenticating grant
 * (`api_key_id`). `origin_mcp_session_id` gives transport-session clients
 * implicit continuity (same session ⇒ same workspace) and dies with the
 * protocol session machinery when the stateless core lands.
 *
 * Soft refs throughout (no FKs): the surface id has no FK target on runtime
 * channels, and rows are TTL-reaped (`expires_at`, refreshed on use) rather
 * than cascade-deleted.
 */
export const workspace = pgTable(
  "workspace",
  {
    /** The full handle (`ws_<uuid>`) — minted server-side, opaque to clients. */
    id: text("id").primaryKey(),
    /** Owning surface: `mcp_server` row id or `service_channel` id (soft ref). */
    mcpServerId: uuid("mcp_server_id").notNull(),
    /** Authenticating grant at mint time; when set, callers must match. */
    apiKeyId: uuid("api_key_id"),
    /** Forwarded end-user identity (`{issuer}#{sub}`); when set, callers must match. */
    principalKey: text("principal_key"),
    /** Transport session that minted the workspace — implicit-continuity lookup key. */
    originMcpSessionId: text("origin_mcp_session_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    index("workspace_principal_idx").on(t.mcpServerId, t.principalKey, t.lastUsedAt),
    index("workspace_origin_session_idx").on(t.mcpServerId, t.originMcpSessionId),
    index("workspace_expiry_idx").on(t.expiresAt),
  ],
);

/**
 * Generic task read-model — the durable handle behind long-running
 * operations (audio transcription today; file ingest next), shaped for the
 * MCP tasks extension (`io.modelcontextprotocol/tasks`) it will back once
 * the 2026-07-28 core lands. Deliberately thin: a task row is identity +
 * subject + caller bindings + TTL. STATUS IS NOT STORED — it is computed on
 * read by a kind-specific adapter from the authoritative domain state (the
 * `uploaded_file` row, the BullMQ job), so the task can never drift from
 * the thing it describes. See `src/lib/tasks/store.ts`.
 *
 * One live task per `(kind, subject_ref)` (unique index): re-starting the
 * same operation returns the same handle with a refreshed TTL.
 */
export const task = pgTable(
  "task",
  {
    /** The full handle (`task_<uuidv7>`) — time-sortable, opaque to clients. */
    id: text("id").primaryKey(),
    /** Adapter key, e.g. `audio_transcription`. */
    kind: text("kind").notNull(),
    /** Kind-specific subject id (e.g. `uploaded_file.id`). */
    subjectRef: text("subject_ref").notNull(),
    /** Owning surface (soft ref, same semantics as `workspace.mcp_server_id`). */
    mcpServerId: uuid("mcp_server_id"),
    /** Caller bindings at creation — mirror the workspace binding model. */
    apiKeyId: uuid("api_key_id"),
    principalKey: text("principal_key"),
    workspaceId: text("workspace_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    ttlExpiresAt: timestamp("ttl_expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex("task_kind_subject_uq").on(t.kind, t.subjectRef),
    index("task_ttl_idx").on(t.ttlExpiresAt),
  ],
);

/**
 * Operator-uploaded file persisted to S3-compatible object storage. Metadata
 * + extracted markdown live here; chunks land in `chunk` with
 * `uploadedFileId` set; embeddings reuse the same
 * `chunk_embedding_{dim}` tables crawl content uses. Search merges both
 * sources in `searchKnowledge`.
 *
 * Three ownership modes (enforced by `uploaded_file_ownership_xor` CHECK):
 *   - **Collection-owned, permanent**: `collectionId` set; the other MCP
 *     columns NULL. Created via the operator UI / REST file endpoints.
 *   - **MCP workspace-scoped, ephemeral**: `mcpServerId` + `workspaceId` +
 *     `expiresAt` set; `collectionId` NULL. Created via the `file-workbench`
 *     upload path, scoped to a server-minted workspace handle, purged
 *     automatically by the cleanup job.
 *   - **MCP host-scoped, permanent**: `mcpServerId` set; `workspaceId` +
 *     `expiresAt` + `collectionId` NULL. Created WITHOUT a workspace — the
 *     file outlives any single workspace (storage-less hosts persist the
 *     file URL and reference it across many chats). Visible to qa/summarize
 *     from any workspace under the same `mcpServerId`.
 */
export const uploadedFile = pgTable(
  "uploaded_file",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    collectionId: uuid("collection_id").references(() => collection.id, {
      onDelete: "cascade",
    }),
    /**
     * Set ⇔ this collection-owned file arrived via the binary push endpoint
     * (`POST /api/sources/{id}/documents/file`), so the binary item lives under
     * the same push data-source wrapper as that source's text documents. Null
     * for operator/MCP uploads. Only valid in the collection-owned mode (see
     * the `uploaded_file_data_source_requires_collection` check).
     */
    dataSourceId: uuid("data_source_id").references(() => dataSource.id, {
      onDelete: "cascade",
    }),
    /**
     * Pusher-supplied stable identity within the push data source — the file
     * counterpart of `source_document.external_id`, giving binary pushes the
     * same upsert-in-place + delete-by-external-id contract as the JSON
     * documents. Null for operator/MCP uploads and for push uploads that
     * omit it. Unique per source via the partial index below.
     */
    externalId: text("external_id"),
    /**
     * Crawled dataset files only (`index_linked_datasets`): the HTML page
     * the tabular link was found on. Scopes the post-crawl orphan sweep the
     * same way `source_document.metadata->>'linkedFromUrl'` scopes the
     * crawled-document sweep — a dataset is only orphaned when its linking
     * page was re-crawled this run and no longer links it. Null elsewhere.
     */
    linkedFromUrl: text("linked_from_url"),
    /**
     * Set ⇔ this row is MCP-owned. The owning surface's scoping id: an
     * `mcp_server` row id on template surfaces, or the `service_channel` id on
     * a published service's derived runtime endpoint. A SOFT reference (no FK)
     * because the runtime surface has no `mcp_server` row. Template-server
     * deletion purges its rows explicitly (`deleteMcpServerBySlug`); runtime
     * session files always carry `expires_at` and fall to the TTL cleanup.
     */
    mcpServerId: uuid("mcp_server_id"),
    /** Owning workspace handle (`workspace.id`, soft ref). Null ⇒ host-scoped. */
    workspaceId: text("workspace_id"),
    name: text("name").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    status: text("status", { enum: ["queued", "processing", "ready", "failed"] }).notNull(),
    error: text("error"),
    /**
     * Operator-assigned provenance tier for this upload (see
     * `src/lib/authority/tiers.ts`), chosen at upload time. Copied onto the
     * file's `source_document.authority_tier` at ingest so first-party uploads
     * can be elevated per-file (manual uploads share one data source, so the
     * tier can't live on the source). Defaults to the `unverified` no-claim baseline.
     */
    authorityTier: text("authority_tier", { enum: AUTHORITY_TIER_VALUES })
      .notNull()
      .default("unverified"),
    /**
     * Operator-assigned confidentiality tier for this upload (see
     * `src/lib/confidentiality/levels.ts`), chosen at upload time and copied
     * onto the file's `source_document.sensitivity` at ingest. Defaults to
     * `internal`: an operator-provided file is private-by-default, raised to
     * `confidential`/`restricted` deliberately.
     */
    sensitivity: text("sensitivity", { enum: SENSITIVITY_LEVEL_VALUES })
      .notNull()
      .default("internal"),
    /**
     * Resolved from collection.embedding_model_id at upload time. Stored
     * explicitly so a later Collection-level swap doesn't make existing files
     * mysteriously unreachable — they keep their original model.
     */
    embeddingModelId: uuid("embedding_model_id")
      .references(() => embeddingModel.id)
      .notNull(),
    /**
     * Per-server transcription model, chosen on the audio-transcription
     * template and stamped at upload from the server's params. The audio
     * extractor resolves THIS model at ingest (no silent fallback to a
     * deployment default). Nullable — only audio uploads carry one; file-
     * workbench documents are parsed mechanically, not transcribed.
     */
    transcriptionModelId: uuid("transcription_model_id").references(() => transcriptionModel.id),
    pageCount: integer("page_count"),
    storageKey: text("storage_key").notNull(),
    extractedMarkdown: text("extracted_markdown"),
    contentHash: bytea("content_hash"),
    /**
     * Speech-to-text metadata — populated only for transcribed audio. The
     * time-coded segments back the MCP transcribe tool's `structuredContent`;
     * the transcript text itself lives in `extracted_markdown` + `chunk` rows.
     */
    transcriptSegments: jsonb("transcript_segments").$type<TranscriptSegment[]>(),
    /** ISO-639-1 language the transcription provider detected, e.g. "sv". */
    transcriptLanguage: text("transcript_language"),
    /** Total audio duration in seconds (transcribed audio only). */
    durationSeconds: integer("duration_seconds"),
    /**
     * Container/codec/bitrate/sample-rate/tags probed from the audio file at
     * ingest (via music-metadata). Audio only; null for other formats and when
     * probing fails. Surfaced by the `audio_metadata` MCP tool.
     */
    audioMetadata: jsonb("audio_metadata").$type<AudioMetadata>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    /** Set ⇔ MCP-owned. Cleanup job purges rows past this timestamp. */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    /**
     * Populated by the tabular ingest path (csv / xlsx) instead of chunks +
     * embeddings. Cached sheet/column/type info for the `inspect_table` tool
     * (no need to re-parse the CSV on every call); `sheetStorageKey` points
     * the `query_table` tool at the CSV blob DuckDB reads. `sampleRows` are
     * capped at 5 — enough for the LLM to see the data shape, small enough
     * to keep the jsonb column bounded. Null for non-tabular files (the
     * chunk/embed pipeline).
     */
    tabularMetadata: jsonb("tabular_metadata").$type<{
      kind: "csv" | "xlsx";
      sheets: Array<{
        name: string;
        columns: Array<{
          name: string;
          type: string;
          /**
           * Per-column value profile computed once at ingest so `inspect_*`
           * can hand the model exact filter values without it firing probe
           * queries (SELECT DISTINCT / MIN-MAX). Absent on rows ingested
           * before this existed. `values` carries the enumerated distinct
           * values for low-cardinality columns; `min`/`max` the range for
           * numeric/temporal columns too wide to enumerate; high-cardinality
           * text carries only `distinctCount`.
           */
          profile?: {
            distinctCount: number;
            values?: string[];
            min?: string;
            max?: string;
          };
        }>;
        rowCount: number;
        /** CSV lines skipped at ingest as unparseable (coverage signal). Absent on old rows. */
        rejectedRows?: number;
        sheetStorageKey: string;
        sampleRows: Array<Record<string, unknown>>;
      }>;
    }>(),
  },
  (t) => [
    index("uploaded_file_workspace_idx").on(t.mcpServerId, t.workspaceId),
    index("uploaded_file_expires_at_idx").on(t.expiresAt),
    index("uploaded_file_data_source_idx").on(t.dataSourceId),
    uniqueIndex("uploaded_file_source_external_uq")
      .on(t.dataSourceId, t.externalId)
      .where(sql`${t.externalId} IS NOT NULL`),
    check(
      "uploaded_file_data_source_requires_collection",
      sql`${t.dataSourceId} IS NULL OR ${t.collectionId} IS NOT NULL`,
    ),
    check(
      "uploaded_file_ownership_xor",
      sql`(${t.collectionId} IS NOT NULL AND ${t.mcpServerId} IS NULL AND ${t.workspaceId} IS NULL AND ${t.expiresAt} IS NULL)
       OR (${t.collectionId} IS NULL AND ${t.mcpServerId} IS NOT NULL AND ${t.workspaceId} IS NOT NULL AND ${t.expiresAt} IS NOT NULL)
       OR (${t.collectionId} IS NULL AND ${t.mcpServerId} IS NOT NULL AND ${t.workspaceId} IS NULL AND ${t.expiresAt} IS NULL)`,
    ),
  ],
);

/**
 * Generic byte-storage staging tier. Decoupled from any MCP server scope:
 * a host POSTs bytes to `/api/uploads` and gets a URL handle;
 * the LLM later calls `ingest_urls(url)` which recognizes the self-URL,
 * reads the bytes from S3, and persists them into a real MCP-scoped
 * `uploaded_file` row, indexing them. The staging row is left intact.
 *
 * Lifecycle: insert on upload → `ingest_urls` copies the bytes
 * (non-destructively, so it can be re-ingested) → expire after
 * `STAGED_FILE_TTL_HOURS` (cleanup job purges). The tier never accumulates
 * beyond TTL.
 *
 * No status / no MCP fields — these are bytes-only. Validation (MIME / size)
 * happens at upload time; ingestion semantics belong to the consumer side.
 */
export const stagedFile = pgTable(
  "staged_file",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    storageKey: text("storage_key").notNull(),
    contentHash: bytea("content_hash").notNull(),
    /**
     * The api_key that staged the bytes. `GET /api/uploads/[id]` only serves
     * the row to this key, so one integration's staged bytes can't be fetched
     * with another integration's bearer (the id alone is unguessable, but a
     * leaked/logged URL shouldn't be enough). SET NULL on key deletion — the
     * row is transient and the server-internal consume path doesn't need it.
     */
    mintedByApiKeyId: uuid("minted_by_api_key_id").references(() => apiKey.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** NOT NULL — staging is always transient. */
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("staged_file_expires_at_idx").on(t.expiresAt)],
);

/**
 * An image extracted from an uploaded document (DOCX embedded media, PDF page
 * images, markdown data-URIs / remote `<img>` references). The bytes live in
 * S3 under `storageKey`; the markdown stored in `uploaded_file.extracted_markdown`
 * (and copied into `chunk.text`) references the asset by a signed URL pointing
 * at `/api/assets/{id}` so a search host can render the image inline next to
 * the relevant passage. See `src/lib/files/asset-store.ts`.
 *
 * Dedup is scoped to the owning file (`uploaded_file_id, content_hash` unique):
 * the same image used twice in one document → one row / one S3 object / two
 * markdown refs. Cross-file dedup is intentionally NOT done — assets share their
 * file's lifecycle (FK cascade) and collection-vs-MCP-session scope differs, so
 * sharing one object across files would break cleanup.
 */
export const fileAsset = pgTable(
  "file_asset",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    uploadedFileId: uuid("uploaded_file_id")
      .references(() => uploadedFile.id, { onDelete: "cascade" })
      .notNull(),
    /** sha256 of the image bytes — dedup key within the owning file. */
    contentHash: bytea("content_hash").notNull(),
    /** Served back as `Content-Type` by the asset route, e.g. "image/png". */
    mimeType: text("mime_type").notNull(),
    storageKey: text("storage_key").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    /** Original reference for debugging — docx rel name, remote URL, or `pdf:page-N`. */
    sourceRef: text("source_ref"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("file_asset_file_hash_uq").on(t.uploadedFileId, t.contentHash),
    index("file_asset_uploaded_file_idx").on(t.uploadedFileId),
  ],
);

/**
 * One chunk of an indexed content unit. Collection-backed content uses
 * `sourceDocumentId`; MCP-scoped/host-scoped uploads that do not belong to a
 * collection use `uploadedFileId`. The CHECK constraint enforces exactly-one-set.
 */
export const chunk = pgTable(
  "chunk",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    uploadedFileId: uuid("uploaded_file_id").references(() => uploadedFile.id, {
      onDelete: "cascade",
    }),
    sourceDocumentId: uuid("source_document_id").references(() => sourceDocument.id, {
      onDelete: "cascade",
    }),
    embeddingModelId: uuid("embedding_model_id")
      .references(() => embeddingModel.id)
      .notNull(),
    chunkNo: integer("chunk_no").notNull(),
    text: text("text").notNull(),
    pageRange: text("page_range"),
    section: text("section"),
    /**
     * Generated full-text vector over `text`, Swedish config (municipal
     * content). Backs the keyword half of hybrid `precise` search, RRF-fused
     * with dense kNN in `search-service.ts`. The `'swedish'` literal regconfig
     * keeps the expression IMMUTABLE (required for a generated column) — the
     * 1-arg `to_tsvector(text)` form is only STABLE and would be rejected.
     */
    textSearch: tsvector("text_search").generatedAlwaysAs(
      (): SQL => sql`to_tsvector('swedish', ${chunk.text})`,
    ),
  },
  (t) => [
    uniqueIndex("chunk_uploaded_file_model_chunk_no_uq").on(
      t.uploadedFileId,
      t.embeddingModelId,
      t.chunkNo,
    ),
    uniqueIndex("chunk_source_document_model_chunk_no_uq").on(
      t.sourceDocumentId,
      t.embeddingModelId,
      t.chunkNo,
    ),
    index("chunk_text_search_gin").using("gin", t.textSearch),
    check(
      "chunk_source_xor_check",
      sql`(CASE WHEN ${t.uploadedFileId} IS NOT NULL THEN 1 ELSE 0 END
         + CASE WHEN ${t.sourceDocumentId} IS NOT NULL THEN 1 ELSE 0 END) = 1`,
    ),
  ],
);

/**
 * Per-URL event log for a `crawl_run`. One row per (run, url) — captures the
 * outcome of every URL Crawlee touched during that run so the operator can
 * answer "which URL failed and why?" on the Source detail page.
 *
 * Statuses:
 *   - `indexed`        — fetched + content changed (or new); document persisted.
 *   - `unchanged`      — fetched; same content_hash as existing source document.
 *   - `http_error`     — Crawlee got a non-2xx after retries. `http_status` set.
 *   - `timeout`        — request handler timed out.
 *   - `fetch_error`    — other Crawlee-side failure (DNS, malformed, etc).
 *   - `indexing_error` — fetched OK but chunking/embedding/persist failed.
 *   - `skipped_unavailable` — discovered link returned a deterministic client
 *     error (401/403 auth-gated, 404/410 gone). Not retried, not counted as a
 *     run failure; `http_status` set so the operator can tell which. An outbound
 *     link to a login-gated e-service is an expected outcome, not a crawl error.
 *
 * `source_document_id` links to the persisted source document row (null for failures).
 * FK uses `SET NULL` so pruning documents does not blow away historic event rows.
 */
export const crawlRunPage = pgTable(
  "crawl_run_page",
  {
    crawlRunId: uuid("crawl_run_id")
      .references(() => crawlRun.id, { onDelete: "cascade" })
      .notNull(),
    url: text("url").notNull(),
    status: text("status", {
      enum: [
        "indexed",
        "unchanged",
        "http_error",
        "timeout",
        "fetch_error",
        "indexing_error",
        "skipped_robots",
        "skipped_unavailable",
      ],
    }).notNull(),
    httpStatus: integer("http_status"),
    errorMessage: text("error_message"),
    isNewPage: boolean("is_new_page").notNull().default(false),
    sourceDocumentId: uuid("source_document_id").references(() => sourceDocument.id, {
      onDelete: "set null",
    }),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.crawlRunId, t.url] })],
);

// ---------------------------------------------------------------------------
// Token usage & cost
// ---------------------------------------------------------------------------

/**
 * Append-only billing/usage ledger. One row per LLM provider call across
 * every code path that talks to OpenAI / Anthropic / openai-compatible
 * endpoints: crawl embedding, file-ingest embedding, search embedding,
 * file-workbench qa-embed / qa-synth, summarize map+reduce.
 *
 * Source of truth: `result.usage` from the Vercel AI SDK on each call.
 * Cost is computed at *insert time* against the price columns on the
 * referenced `embedding_model` / `completion_model` row, then denormalized
 * here — so historical rows stay correct after price changes. Currency is
 * a label on the number, not a conversion key: every report must
 * `GROUP BY cost_currency`. We never sum across currencies.
 *
 * `traceId` / `spanId` are reserved for the later observability phase
 * (Plan A). They stay NULL until the OTel SDK is registered; the
 * recorder reads `trace.getActiveSpan()?.spanContext()` defensively so
 * Phase 1 simply records NULL.
 */
export const usageEvent = pgTable(
  "usage_event",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
    kind: text("kind", { enum: ["embed", "complete", "rerank", "transcribe"] }).notNull(),
    provider: text("provider", {
      enum: ["openai", "anthropic", "openai-compatible"],
    }).notNull(),
    modelKind: text("model_kind", {
      enum: ["embedding", "completion", "rerank", "transcription"],
    }).notNull(),
    /**
     * Soft reference to `embedding_model.id`, `completion_model.id`,
     * `rerank_model.id`, or `transcription_model.id` depending on `modelKind`.
     * No FK so deleting / re-registering a model row doesn't cascade into
     * billing history.
     */
    modelId: uuid("model_id"),
    /** Denormalized wire-level model id at the time of the call (immutable in this row). */
    modelName: text("model_name").notNull(),
    inputTokens: integer("input_tokens").notNull(),
    /** NULL for embeddings (input-billed only). */
    outputTokens: integer("output_tokens"),
    cachedInputTokens: integer("cached_input_tokens"),
    reasoningTokens: integer("reasoning_tokens"),
    /**
     * Seconds of audio processed — the billable unit for `kind = 'transcribe'`
     * (cost = audioSeconds / 60 * transcription_model.pricePerMinute). NULL for
     * every other kind, which bill on token counts.
     */
    audioSeconds: integer("audio_seconds"),
    /** ISO-4217. Denormalized from the model row at insert time. */
    costCurrency: text("cost_currency"),
    costInput: numeric("cost_input", { precision: 18, scale: 8 }),
    costOutput: numeric("cost_output", { precision: 18, scale: 8 }),
    costTotal: numeric("cost_total", { precision: 18, scale: 8 }),
    latencyMs: integer("latency_ms").notNull(),
    // Plain text column (no DB CHECK / pg enum); this list is the TS-level
    // source of truth, mirrored in `CallPhase` (src/lib/usage/types.ts). Keep
    // the two in sync. Legacy rows may carry phases since dropped from the list.
    callPhase: text("call_phase", {
      enum: [
        "crawl-embed",
        "crawl-file-embed",
        "migrate-embed",
        "file-ingest-embed",
        "file-ingest-transcribe",
        "search-embed",
        "helper-draft",
        "space-setup",
        "gap-remediation",
        "source-type-advisor",
        "curated-authoring",
        "brief-headline",
        "tag-vocabulary",
        "tag-assignment",
        "insights-embed",
        "insights-label",
        "topic-label",
        "qa-embed",
        "qa-synth",
        "push-ingest-embed",
        "summarize-map",
        "summarize-reduce",
        "deep-retrieve-analyze",
        "deep-retrieve-grade",
        "overview-map",
        "overview-reduce",
        "deep-research-plan",
        "deep-research-synthesize",
        "qa-groundedness",
        "overview-groundedness",
        "deep-research-groundedness",
        "eval-score-faithfulness",
        "eval-score-answer",
        "eval-assistant-chat",
        "mcp-chat-plan",
        "mcp-chat-synth",
        "rerank",
      ],
    }).notNull(),
    mcpServerId: uuid("mcp_server_id"),
    mcpSessionId: text("mcp_session_id"),
    toolName: text("tool_name"),
    collectionId: uuid("collection_id"),
    uploadedFileId: uuid("uploaded_file_id"),
    crawlRunId: uuid("crawl_run_id"),
    /** Owning eval run, for per-run cost rollups. No FK (orphans are safe). */
    evalRunId: uuid("eval_run_id"),
    /** Reserved for the future per-department cost-attribution feature. */
    departmentId: uuid("department_id"),
    /**
     * Authenticating grant (`api_key.id`) for serving cost. No FK so deleting a
     * grant doesn't cascade into billing history. NULL for non-serving paths
     * (indexing / insights / eval / helper / operator playground).
     */
    apiKeyId: uuid("api_key_id"),
    /** W3C TraceContext ids. NULL until the OTel SDK is registered (Plan A). */
    traceId: text("trace_id"),
    spanId: text("span_id"),
    /** Set when the LLM call itself failed (tokens may still be billed). */
    error: text("error"),
  },
  (t) => [
    index("usage_event_ts_idx").on(t.ts),
    index("usage_event_phase_ts_idx").on(t.callPhase, t.ts),
    index("usage_event_server_ts_idx").on(t.mcpServerId, t.ts),
    index("usage_event_coll_ts_idx").on(t.collectionId, t.ts),
    index("usage_event_model_ts_idx").on(t.modelId, t.ts),
    index("usage_event_eval_run_ts_idx").on(t.evalRunId, t.ts),
    index("usage_event_dept_ts_idx").on(t.departmentId, t.ts),
    index("usage_event_apikey_ts_idx").on(t.apiKeyId, t.ts),
    check(
      "usage_event_cost_currency_format",
      sql`${t.costCurrency} IS NULL OR ${t.costCurrency} ~ '^[A-Z]{3}$'`,
    ),
    check(
      "usage_event_cost_currency_consistency",
      sql`(${t.costTotal} IS NULL AND ${t.costCurrency} IS NULL)
       OR (${t.costTotal} IS NOT NULL AND ${t.costCurrency} IS NOT NULL)`,
    ),
    check(
      "usage_event_embed_no_output_cost",
      sql`${t.kind} = 'complete' OR (${t.outputTokens} IS NULL AND ${t.costOutput} IS NULL)`,
    ),
  ],
);

/**
 * Operator-configured spending caps over the `usage_event` ledger. One row
 * per (scope, currency): `total` caps the whole deployment, the kind scopes
 * cap one model kind, and a multi-currency deployment holds one cap per
 * currency under the same scope (Ladan never sums or converts across
 * currencies — each cap counts only spend in its own currency). The window
 * is a rolling 30 days. Enforcement is pre-flight via
 * `src/lib/usage/cost-caps.ts` and approximate by design (short-TTL cached
 * spend), so a few calls may land past the boundary.
 */
export const costCap = pgTable(
  "cost_cap",
  {
    // Plain text (no DB CHECK); TS source of truth is `CapScope` in
    // src/lib/usage/cost-caps-core.ts. `total` + the four model kinds + the
    // four `feature:<key>` scopes (operator-assist / insights / groundedness /
    // playground), which cap a feature's spend across its call phases.
    scope: text("scope", {
      enum: [
        "total",
        "embedding",
        "completion",
        "rerank",
        "transcription",
        "feature:operator-assist",
        "feature:insights",
        "feature:groundedness",
        "feature:playground",
      ],
    }).notNull(),
    /** ISO-4217. Part of the key: one cap per currency per scope. */
    currency: text("currency").notNull(),
    amount: numeric("amount", { precision: 18, scale: 8 }).notNull(),
    /** Surface an in-app warning callout once spend crosses 80% of the cap. */
    warnAt80: boolean("warn_at_80").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.scope, t.currency] }),
    check("cost_cap_amount_positive", sql`${t.amount} > 0`),
    check("cost_cap_currency_format", sql`${t.currency} ~ '^[A-Z]{3}$'`),
  ],
);

/**
 * On/off switch for the optional, internal AI features (the ✨ operator-assist
 * helper, insights gap-mining, groundedness scoring, the operator playground).
 * One row per feature; a missing row means enabled (default-on). Lets an
 * operator turn off a feature whose cost is too high without touching config or
 * env. Core indexing/retrieval/eval are not listed — they are the product and
 * stay always-on (visibility + caps only).
 */
export const featureSetting = pgTable("feature_setting", {
  feature: text("feature", {
    enum: ["operator-assist", "insights", "groundedness", "playground"],
  })
    .primaryKey()
    .notNull(),
  enabled: boolean("enabled").notNull().default(true),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// ---------------------------------------------------------------------------
// audit_log — compliance-grade append-only record.
//
// Every mutating endpoint, every MCP tool call, every admin action writes
// one row. The chain is verified by walking it from genesis: each row's
// row_hash = sha256(prev_hash ‖ canonical(this row's content)). Tamper-
// evident: changing `params` after the fact would require recomputing the
// row's row_hash AND every subsequent row's row_hash.
//
// `seq` (bigserial) gives chain order; advisory lock around insert prevents
// a race where two concurrent writes both read the same prev_hash.
//
// `action` and `actor_kind` are plain text — the AuditAction discriminated
// union in src/lib/audit/types.ts keeps the vocabulary central without DDL
// churn when new actions are added.
// ---------------------------------------------------------------------------

export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    seq: bigserial("seq", { mode: "bigint" }).notNull(),
    ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
    action: text("action").notNull(),
    actorKind: text("actor_kind", {
      enum: ["operator", "api-key", "mcp-user", "worker", "system", "anonymous"],
    }).notNull(),
    actorRef: text("actor_ref"),
    sessionRef: text("session_ref"),
    targetType: text("target_type"),
    targetId: text("target_id"),
    toolName: text("tool_name"),
    /** Redacted input — see src/lib/audit/redact.ts. */
    params: jsonb("params").notNull(),
    result: text("result", { enum: ["ok", "error"] }).notNull(),
    errorMessage: text("error_message"),
    latencyMs: integer("latency_ms"),
    traceId: text("trace_id"),
    spanId: text("span_id"),
    /**
     * Client IP of the caller (trusted-proxy hop of X-Forwarded-For, see
     * `TRUSTED_PROXY_HOPS`), `/24`-masked when `AUDIT_MASK_IP`. Null for
     * internal/worker calls with no request context. Folded into the hash
     * chain **omit-when-absent** (see recordAudit), so rows written before
     * this column existed still verify.
     */
    sourceIp: text("source_ip"),
    /** Previous row's row_hash. Genesis row uses 32 zero bytes. */
    prevHash: bytea("prev_hash").notNull(),
    /** sha256(prev_hash ‖ canonical(this row's content fields)). */
    rowHash: bytea("row_hash").notNull(),
  },
  (t) => [
    uniqueIndex("audit_log_seq_uq").on(t.seq),
    index("audit_log_ts_idx").on(t.ts),
    index("audit_log_action_ts_idx").on(t.action, t.ts),
    index("audit_log_actor_ts_idx").on(t.actorKind, t.actorRef, t.ts),
    index("audit_log_trace_idx").on(t.traceId),
    // Supports deriving a resource's creator: earliest `*.create` event per
    // (target_type, target_id) — see src/lib/audit/creators.ts.
    index("audit_log_target_idx").on(t.targetType, t.targetId, t.seq),
  ],
);

// ---------------------------------------------------------------------------
// query_signal — per-call retrieval-quality signal for gap analytics.
//
// One row per knowledge-tool invocation (search_knowledge / overview /
// deep_research / file_workbench_qa). It records the redacted query text and
// the retrieval OUTCOME — hit count, top score, and (when the optional
// groundedness check runs) the answer's groundedness — which the audit log
// does not carry. The gap-mining job on the eval worker reads this table to
// cluster low-quality queries into themes.
//
// Append-only and NOT hash-chained (it is analytics, not compliance). `seq`
// (bigserial) is a monotone cursor so the miner scans "rows since the last
// processed seq" without timestamp skew. `query_text` is run through the
// audit redactor (src/lib/audit/redact.ts) before insert.
// ---------------------------------------------------------------------------

export const querySignal = pgTable(
  "query_signal",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    seq: bigserial("seq", { mode: "bigint" }).notNull(),
    ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
    /** Which knowledge tool produced this signal. */
    toolKind: text("tool_kind", {
      enum: ["search_knowledge", "overview", "deep_research", "file_workbench_qa"],
    }).notNull(),
    /** Wire-format tool name the caller invoked. */
    toolName: text("tool_name"),
    /** The caller's query, redacted (see redact) before insert. The miner clusters on it. */
    queryText: text("query_text").notNull(),
    /** Soft ref to mcp_server.id. No FK so deleting a server keeps the history. */
    mcpServerId: uuid("mcp_server_id"),
    mcpSessionId: text("mcp_session_id"),
    /**
     * Authenticating grant (`api_key.id`) that made the call. No FK so deleting
     * a grant keeps the history. NULL for non-serving paths (eval, operator
     * playground) and rows predating the column. Anchors the per-grant session
     * viewer so it filters by grant directly instead of joining on session id.
     */
    apiKeyId: uuid("api_key_id"),
    /**
     * W3C trace id of the originating span, when the OTel SDK is registered.
     * Lets the session viewer deep-link a row to its full Langfuse trace (the
     * only store of the answer prose). NULL when tracing is off.
     */
    traceId: text("trace_id"),
    /** First collection the tool searched, a grouping hint. No FK. */
    collectionId: uuid("collection_id"),
    /** Results / sources retrieved. 0 means nothing was found. */
    hitCount: integer("hit_count").notNull(),
    /** Top dense-similarity score, when the tool exposes one (search_knowledge). */
    topScore: real("top_score"),
    /**
     * Answer groundedness 0..1, filled by the optional per-tool groundedness
     * check. NULL when the check is off or the tool returns passages, not prose.
     */
    groundedness: real("groundedness"),
    /**
     * Which sources the tool returned (capped at `QUERY_SIGNAL_RETRIEVED_CAP`,
     * see `toRetrievedSources`):
     * the per-query input→output record (IMY explainability duty) that
     * otherwise only lives in optional 30-day OTel traces. Soft document refs
     * plus denormalized url/title so display survives document deletion. NULL
     * on error rows, zero-hit rows, and rows predating the column. Rides the
     * `QUERY_SIGNAL_RETENTION_DAYS` prune with the rest of the row.
     */
    retrieved: jsonb("retrieved").$type<RetrievedSource[]>(),
    /** `redirected` = tool pointed the model to a better-suited tool (never a weak signal). */
    result: text("result", { enum: ["ok", "error", "redirected"] }).notNull(),
  },
  (t) => [
    uniqueIndex("query_signal_seq_uq").on(t.seq),
    index("query_signal_ts_idx").on(t.ts),
    index("query_signal_tool_ts_idx").on(t.toolKind, t.ts),
    index("query_signal_server_ts_idx").on(t.mcpServerId, t.ts),
    index("query_signal_coll_ts_idx").on(t.collectionId, t.ts),
    index("query_signal_apikey_ts_idx").on(t.apiKeyId, t.ts),
  ],
);

// ---------------------------------------------------------------------------
// gap_cluster / gap_mine_state — knowledge-gap analytics.
//
// The gap-mine job (on the eval worker) reads low-quality `query_signal` rows
// (zero hits, low score, errors, low groundedness), clusters them per
// collection in that collection's embedding space, labels each cluster with a
// theme + suggested action via the helper-default completion model, and upserts
// `gap_cluster`. `gap_mine_state` is a singleton cursor (the max query_signal
// `seq` already mined) so each run only processes new signals.
// ---------------------------------------------------------------------------

/** One applied fix recorded on a gap cluster (display-only resolution trail). */
export type AppliedRemediation = {
  kind: "install_catalog_source" | "tune_crawl" | "create_space";
  /** Proper-noun label of what was applied (source/space/model name). */
  label: string;
  /** The knowledge space the fix targeted. */
  targetSpace: string;
  /** ISO-8601 timestamp the fix was applied. */
  appliedAt: string;
};

export const gapCluster = pgTable(
  "gap_cluster",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Operator triage state. */
    status: text("status", { enum: ["open", "addressed", "dismissed"] })
      .notNull()
      .default("open"),
    /** Collection the gap belongs to. Soft ref (no FK) so history survives deletion. */
    collectionId: uuid("collection_id"),
    /** `embedding_model.seq` the centroid lives in — merges compare same-space centroids only. */
    embeddingModelKey: integer("embedding_model_key").notNull(),
    /** LLM-assigned theme label and the suggested action to close the gap. */
    themeLabel: text("theme_label").notNull(),
    suggestedAction: text("suggested_action").notNull(),
    /** Representative (redacted) example queries from the cluster. */
    exampleQueries: jsonb("example_queries").notNull(),
    /** Which signal triggers contributed: zero_hit | low_score | error | low_groundedness. */
    signalKinds: jsonb("signal_kinds").notNull(),
    /** Number of signals folded into this cluster. */
    queryCount: integer("query_count").notNull(),
    /**
     * Remediations the operator applied to this gap, appended on each apply.
     * The resolution record shown in the Insights drawer so a returning
     * operator sees what fix landed (and when), not a blank "suggest" button.
     */
    appliedRemediations: jsonb("applied_remediations")
      .$type<AppliedRemediation[]>()
      .notNull()
      .default([]),
    /** Cluster centroid (mean of member query embeddings) for incremental merge. */
    centroid: realArray("centroid").notNull(),
    firstSeen: timestamp("first_seen", { withTimezone: true }).notNull().defaultNow(),
    lastSeen: timestamp("last_seen", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("gap_cluster_status_idx").on(t.status, t.lastSeen),
    index("gap_cluster_coll_idx").on(t.collectionId, t.status),
  ],
);

/** Singleton cursor: the highest `query_signal.seq` the gap-mine job has processed. */
export const gapMineState = pgTable("gap_mine_state", {
  id: text("id").primaryKey().default("singleton"),
  lastSeq: bigint("last_seq", { mode: "bigint" })
    .notNull()
    .default(sql`0`),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Morgonbriefen's LLM layer cache — one row per reporting day + UI locale.
 * The deterministic brief (facts, mode, template sentences) is recomputed on
 * every render; only the mode-04 headline/lead-ins live here. `facts_signature`
 * hashes the sentence-bearing fact subset: a mismatch means the facts moved
 * and the next visit re-enqueues generation (`brief-enrich` on the eval
 * worker). Rows older than a week are pruned by the same job.
 */
export const morningBrief = pgTable(
  "morning_brief",
  {
    /** Reporting day `YYYY-MM-DD` in `REPORTING_TIME_ZONE`. */
    day: text("day").notNull(),
    locale: text("locale", { enum: ["sv", "en"] }).notNull(),
    factsSignature: text("facts_signature").notNull(),
    status: text("status", { enum: ["pending", "ready", "failed"] }).notNull(),
    enrichment: jsonb("enrichment").$type<BriefEnrichment | null>(),
    generatedAt: timestamp("generated_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.day, t.locale] })],
);

// ---------------------------------------------------------------------------
// Space topics — the aggregate middle altitude between "list of spaces" and
// "N thousand documents". A worker job clusters each collection's document
// vectors (Tier 2 `ce_*` tables averaged per document) and labels the clusters
// with the helper model, yielding ~5–100 drillable topic rows per space. Full
// per-collection recompute on each mine (no incremental merge); assignments
// live in `space_topic_document` so the tree can drill topic → documents.
// ---------------------------------------------------------------------------

export const spaceTopic = pgTable(
  "space_topic",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    collectionId: uuid("collection_id")
      .notNull()
      .references(() => collection.id, { onDelete: "cascade" }),
    /** Null for top-level topics; children of a split topic point at their parent. */
    parentTopicId: uuid("parent_topic_id").references((): AnyPgColumn => spaceTopic.id, {
      onDelete: "cascade",
    }),
    /** 0 = top level, 1 = sub-topic. */
    depth: integer("depth").notNull().default(0),
    /** Operator UI is bilingual — both labels are generated at label time. */
    labelSv: text("label_sv").notNull(),
    labelEn: text("label_en").notNull(),
    docCount: integer("doc_count").notNull(),
    /** Latest `source_document.updated_at` among members — the topic's freshness. */
    freshness: timestamp("freshness", { withTimezone: true }),
    /** `embedding_model.seq` the centroid lives in (same convention as gap_cluster). */
    embeddingModelKey: integer("embedding_model_key").notNull(),
    /** Cluster centroid (mean of member document vectors), portable real[]. */
    centroid: realArray("centroid").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("space_topic_coll_idx").on(t.collectionId, t.depth)],
);

/** Topic membership: which documents a topic folds, with distance for "top docs". */
export const spaceTopicDocument = pgTable(
  "space_topic_document",
  {
    spaceTopicId: uuid("space_topic_id")
      .notNull()
      .references(() => spaceTopic.id, { onDelete: "cascade" }),
    sourceDocumentId: uuid("source_document_id")
      .notNull()
      .references(() => sourceDocument.id, { onDelete: "cascade" }),
    /** Cosine distance to the topic centroid — lower = more central/representative. */
    distance: real("distance").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.spaceTopicId, t.sourceDocumentId] }),
    index("space_topic_document_doc_idx").on(t.sourceDocumentId),
  ],
);

/**
 * Per-collection mine signature: skip re-clustering (and the LLM label call)
 * when the collection's ready-document set is unchanged since the last mine.
 */
export const topicMineState = pgTable("topic_mine_state", {
  collectionId: uuid("collection_id")
    .primaryKey()
    .references(() => collection.id, { onDelete: "cascade" }),
  docCount: integer("doc_count").notNull(),
  lastDocAt: timestamp("last_doc_at", { withTimezone: true }),
  minedAt: timestamp("mined_at", { withTimezone: true }).notNull().defaultNow(),
});

// ---------------------------------------------------------------------------
// Queue metric snapshots (recorded every sweep tick for historical charts)
// ---------------------------------------------------------------------------

export const queueMetricSnapshot = pgTable(
  "queue_metric_snapshot",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
    queueName: text("queue_name").notNull(),
    activeCount: integer("active_count").notNull(),
    waitingCount: integer("waiting_count").notNull(),
    delayedCount: integer("delayed_count").notNull(),
    failedCount: integer("failed_count").notNull(),
    completedCount: integer("completed_count").notNull(),
    maxConcurrency: integer("max_concurrency").notNull(),
  },
  (t) => [
    index("queue_metric_snapshot_ts_idx").on(t.ts),
    index("queue_metric_snapshot_queue_ts_idx").on(t.queueName, t.ts),
  ],
);

/**
 * Live worker-process registry for the Systemstatus "Workers" table. Each
 * BullMQ worker process upserts its row on boot and refreshes `last_seen_at` on
 * an interval; a clean shutdown deletes the row. A process that was SIGKILLed
 * leaves a stale row, which the page renders as "kraschad" once `last_seen_at`
 * crosses the staleness ceiling. Not a time series — one row per live process.
 */
export const workerHeartbeat = pgTable(
  "worker_heartbeat",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Stable identity for upsert: `${role}-${pid}@${hostname}`. */
    workerId: text("worker_id").notNull().unique(),
    role: text("role").notNull(),
    pid: integer("pid").notNull(),
    hostname: text("hostname").notNull(),
    queueName: text("queue_name").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    /** Label of the in-flight job, or null when the worker is idle. */
    currentJob: text("current_job"),
  },
  (t) => [index("worker_heartbeat_last_seen_idx").on(t.lastSeenAt)],
);

// ---------------------------------------------------------------------------
// Storage metric snapshots (platform-hosting cost meter)
// ---------------------------------------------------------------------------
//
// Layer 2 of the cost model: where `usage_event` meters model-inference spend
// (the customer's BYO provider tokens), this captures what it costs Oddly Even
// to HOST the instance — Postgres bytes + S3 object bytes/counts. One row is
// written periodically by the `storage-sweep` repeatable job (see
// `src/lib/queue/refresh-sweep.ts`); the authoritative S3 walk is too slow to
// run on a request, so the UI/endpoint read the latest snapshot for S3 numbers
// and compute the cheap Postgres + tracked-bytes figures live. Single-tenant
// per deployment, so these are instance-global totals — a central control plane
// scrapes one row per customer instance. Rows older than 30 days are pruned.
export const storageMetricSnapshot = pgTable(
  "storage_metric_snapshot",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
    /** `pg_database_size(current_database())` at sweep time. */
    dbBytes: bigint("db_bytes", { mode: "number" }).notNull(),
    /** Authoritative S3 footprint from a paginated `ListObjectsV2` walk. */
    s3Bytes: bigint("s3_bytes", { mode: "number" }).notNull(),
    s3ObjectCount: bigint("s3_object_count", { mode: "number" }).notNull(),
    /** Fast DB-tracked estimate: SUM(size_bytes) over the file tiers. */
    trackedBytes: bigint("tracked_bytes", { mode: "number" }).notNull(),
    fileCount: bigint("file_count", { mode: "number" }).notNull(),
    chunkCount: bigint("chunk_count", { mode: "number" }).notNull(),
    embeddingCacheRows: bigint("embedding_cache_rows", { mode: "number" }).notNull(),
    collectionCount: bigint("collection_count", { mode: "number" }).notNull(),
    /** Per-table `pg_total_relation_size` breakdown, largest-first. */
    tableSizes: jsonb("table_sizes").$type<{ table: string; bytes: number }[]>().notNull(),
  },
  (t) => [index("storage_metric_snapshot_ts_idx").on(t.ts)],
);

// ---------------------------------------------------------------------------
// Operator users
// ---------------------------------------------------------------------------
//
// Replaces the legacy single-shared-ADMIN_SECRET model. Two flavors of user
// coexist:
//   - `source='local'` — argon2id-hashed `passwordHash`. The deployment
//     ships seeded with one such row (`admin` / `admin`,
//     mustChangeCredentials=true) so a fresh install is usable without
//     touching env vars.
//   - `source='idp'` — provisioned on first OIDC login. We key off
//     `(idpIssuer, idpSubject)` so a user's IdP migration doesn't accidentally
//     create a duplicate. Only IdP tokens carrying the `ladan:admin` scope
//     reach the upsert (enforced in `src/lib/auth/users.ts`).
//
// `mustChangeCredentials` is set on the bootstrap row and on
// `setUserPassword(..., { force: true })`; the proxy middleware refuses to
// route the session anywhere except `/login/change-credentials` until the
// flag is cleared.

export const user = pgTable(
  "user",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    username: text("username").notNull().unique(),
    displayName: text("display_name").notNull(),
    email: text("email"),
    /** argon2id; null for IdP-only users. */
    passwordHash: text("password_hash"),
    /**
     * Operator RBAC role. Defaults to `admin` so upgrades are zero-behavior-
     * change — every pre-existing operator stays a full admin until demoted.
     * Enum is sourced from `USER_ROLES` (`src/lib/auth/rbac.ts`) so the DB and
     * the CASL ability builder never drift.
     */
    role: text("role", { enum: USER_ROLES }).notNull().default("admin"),
    mustChangeCredentials: boolean("must_change_credentials").notNull().default(false),
    /** IdP `sub`; null for local-only users. */
    idpSubject: text("idp_subject"),
    /** IdP issuer URL at provisioning time. */
    idpIssuer: text("idp_issuer"),
    source: text("source", { enum: ["local", "idp"] }).notNull(),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    /**
     * Morgonbrief dateline anchors: the latest brief visit, plus the last
     * visit on an EARLIER reporting day (`brief_prev_visit_at` drives
     * "sedan du var här i fredags" and is stable across same-day refreshes).
     */
    briefLastVisitAt: timestamp("brief_last_visit_at", { withTimezone: true }),
    briefPrevVisitAt: timestamp("brief_prev_visit_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("user_idp_subject_uq").on(t.idpIssuer, t.idpSubject),
    check(
      "user_credential_check",
      sql`(${t.source} = 'local' AND ${t.passwordHash} IS NOT NULL)
       OR (${t.source} = 'idp' AND ${t.idpSubject} IS NOT NULL AND ${t.idpIssuer} IS NOT NULL)`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// Eval / feedback harness
//
// `eval_set` → `eval_question` author golden Q&A over a chosen set of
// *collections* (the `eval_set_collection` join) — the operator's knowledge
// under test. The collections must share one embedding model (a single search
// can't cross vector spaces); the model is derived, never picked. An
// `eval_run` executes a set against one (arm_a) or
// two (arm_a + arm_b) arms; an arm names a real grant (api_key) or raw endpoint
// (mcp_server) + the tool to drive, and is resolved at run time to the exact
// config a live consumer would get. Each `eval_result` is one question × variant:
// positional metrics (P@k / MRR / nDCG) for hit-returning tools, or answer +
// citation-grounding metrics for synthesis tools (overview / deep_research). The
// runner mirrors the crawl_run / model_migration job shape: a server action
// writes a `queued` row, the `eval` worker flips it through running → completed.
// ---------------------------------------------------------------------------

export const evalSet = pgTable("eval_set", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  description: text("description"),
  /**
   * Soft pointer to the grant this set was authored from. The set's collections
   * are a snapshot (derived once, then editable) — this is purely a UX hint so
   * the run dialog defaults its arm to that grant. `set null` on grant delete so
   * the set survives. Null for sets created from a manual collection pick.
   */
  originGrantId: uuid("origin_grant_id").references(() => apiKey.id, { onDelete: "set null" }),
  /**
   * Grain at which a question's `expectedSourceIds` are matched against hits:
   * `document` (sourceDocumentId ?? sourceId — survives re-indexing) or
   * `chunk` (chunkId — exact passage, brittle to re-embedding). Set per set
   * because it changes how authors curate expected ids AND how scoring resolves.
   */
  matchGrain: text("match_grain", { enum: ["document", "chunk"] })
    .notNull()
    .default("document"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * The collections a set scores over — the operator's knowledge under test. All
 * rows for one set must share an embedding model (enforced in `createEvalSet`,
 * not the DB). A set authored against `{A, B}` is reusable by any grant/endpoint
 * whose resolved collections cover them.
 */
export const evalSetCollection = pgTable(
  "eval_set_collection",
  {
    evalSetId: uuid("eval_set_id")
      .references(() => evalSet.id, { onDelete: "cascade" })
      .notNull(),
    collectionId: uuid("collection_id")
      .references(() => collection.id, { onDelete: "cascade" })
      .notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.evalSetId, t.collectionId] }),
    index("eval_set_collection_set_idx").on(t.evalSetId),
  ],
);

export const evalQuestion = pgTable(
  "eval_question",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    evalSetId: uuid("eval_set_id")
      .references(() => evalSet.id, { onDelete: "cascade" })
      .notNull(),
    query: text("query").notNull(),
    /** Resolved match ids; semantics depend on the set's `matchGrain`. Scoring reads these. */
    expectedSourceIds: text("expected_source_ids")
      .array()
      .notNull()
      .default(sql`'{}'`),
    /** Author-facing mirror ([{ id, label, note? }]); NOT used for scoring. */
    expectedSources: jsonb("expected_sources").$type<ExpectedSource[]>().notNull().default([]),
    /**
     * Optional gold answer / rubric. Strengthens the answer-quality judge for
     * synthesis arms (overview / deep_research); ignored by retrieval scoring.
     */
    referenceAnswer: text("reference_answer"),
    /**
     * Tool KINDS the host model is expected to route to (assistant arms only;
     * validated against `KNOWLEDGE_TOOL_KINDS`). Empty = don't score routing
     * for this question. Kinds, not wire names, so per-endpoint renames don't
     * break the annotation.
     */
    expectedTools: text("expected_tools")
      .array()
      .notNull()
      .default(sql`'{}'`),
    /**
     * The correct behavior is NO knowledge-tool call (chit-chat, greetings).
     * Mutually exclusive with `expectedTools`; rolls into `noToolCompliance`.
     */
    noToolExpected: boolean("no_tool_expected").notNull().default(false),
    /**
     * When set, assistant arms send this recipe's built body (vars substituted
     * from `recipeArgs`) as the user message instead of `query` — how the
     * recipe catalog gets evaluated with the same machinery. Soft id into the
     * resolved recipe catalog; tool arms ignore it and use `query`.
     */
    recipeId: text("recipe_id"),
    recipeArgs: jsonb("recipe_args").$type<Record<string, string>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("eval_question_set_idx").on(t.evalSetId)],
);

export const evalRun = pgTable(
  "eval_run",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    evalSetId: uuid("eval_set_id")
      .references(() => evalSet.id, { onDelete: "cascade" })
      .notNull(),
    /** Arm under test, resolved at run time (grant/endpoint + tool + overrides). */
    armA: jsonb("arm_a").$type<EvalArm>().notNull(),
    /** Null = single-arm run. */
    armB: jsonb("arm_b").$type<EvalArm>(),
    /** Null = no LLM judge; set null on model delete so the run row survives. */
    judgeCompletionModelId: uuid("judge_completion_model_id").references(() => completionModel.id, {
      onDelete: "set null",
    }),
    status: text("status", {
      enum: ["queued", "running", "completed", "failed", "cancelled"],
    }).notNull(),
    /** Aggregate rollup, written when the run finishes. */
    summary: jsonb("summary").$type<EvalRunSummary>(),
    error: text("error"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("eval_run_set_idx").on(t.evalSetId, t.createdAt),
    uniqueIndex("eval_run_one_active_per_set")
      .on(t.evalSetId)
      .where(sql`${t.status} IN ('queued', 'running')`),
  ],
);

export const evalResult = pgTable(
  "eval_result",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    evalRunId: uuid("eval_run_id")
      .references(() => evalRun.id, { onDelete: "cascade" })
      .notNull(),
    evalQuestionId: uuid("eval_question_id")
      .references(() => evalQuestion.id, { onDelete: "cascade" })
      .notNull(),
    variant: text("variant", { enum: ["a", "b"] }).notNull(),
    /** Which metric family this row carries — fixed by the arm's tool. */
    metricKind: text("metric_kind", { enum: ["retrieval", "answer", "toolflow"] })
      .$type<MetricKind>()
      .notNull(),
    /** Collections the arm actually resolved to (ceiling-intersected), for audit. */
    resolvedCollectionIds: text("resolved_collection_ids")
      .array()
      .notNull()
      .default(sql`'{}'`),

    // --- Retrieval arms (search_knowledge / deep_retrieve) -------------------
    /** Full post-rerank hits — the re-scoring artifact. Null for answer arms. */
    hits: jsonb("hits").$type<SearchHit[]>(),
    /** Resolved match id per rank position (parallel to hitScores/order of `hits`). */
    hitIds: text("hit_ids").array(),
    hitScores: realArray("hit_scores"),
    /** P@1..P@k. Null for answer arms. */
    precisionAtK: realArray("precision_at_k"),
    mrr: real("mrr"),
    ndcg: real("ndcg"),
    /** Faithfulness judge (retrieval arms). Null when the run had no judge. */
    judgeScore: real("judge_score"),
    judgeReasoning: text("judge_reasoning"),

    // --- Answer arms (overview / deep_research) ------------------------------
    /** The prose answer the synthesis tool produced. Null for retrieval arms. */
    answerText: text("answer_text"),
    /** Citations the answer emitted, grain-resolved for grounding metrics. */
    citations: jsonb("citations").$type<EvalCitation[]>(),
    /** Citation grounding vs the question's expected ids. Null for retrieval arms. */
    citationPrecision: real("citation_precision"),
    citationRecall: real("citation_recall"),
    /** Answer-quality judge. Null when the run had no judge. */
    answerScore: real("answer_score"),
    answerReasoning: text("answer_reasoning"),

    // --- Assistant arms (assistant_chat) — toolflow rows also reuse the ------
    // --- answer columns above for the final text + citation grounding. -------
    /** Full conversation transcript (size-capped), for the results drawer. */
    transcript: jsonb("transcript").$type<EvalTranscript>(),
    /** Host made any tool call at all (incl. helper/meta). */
    calledAnyTool: boolean("called_any_tool"),
    /** Calls to knowledge-category tools (the routable set). */
    knowledgeCalls: integer("knowledge_calls"),
    /** First knowledge call's kind ∈ the question's expectedTools. Null = unscored. */
    routingFirstCorrect: boolean("routing_first_correct"),
    routingAnyCorrect: boolean("routing_any_correct"),
    /** Knowledge calls outside expectedTools. Null when the question doesn't score routing. */
    extraneousCalls: integer("extraneous_calls"),
    /** Agentic-loop steps the host used. */
    stepsUsed: integer("steps_used"),

    /** Best-effort OTel trace of this question's retrieval. */
    traceId: text("trace_id"),
    latencyMs: integer("latency_ms").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("eval_result_run_q_variant_uq").on(t.evalRunId, t.evalQuestionId, t.variant),
    index("eval_result_run_idx").on(t.evalRunId),
  ],
);

// ---------------------------------------------------------------------------
// otel_span / otel_log — the built-in telemetry store.
//
// Ladan can act as its own OTLP/HTTP backend: point
// OTEL_EXPORTER_OTLP_ENDPOINT at this deployment's /api/otlp and the ingest
// routes (gated by OTEL_INGEST_KEY) decode the OTLP/JSON export requests from
// the web + worker processes into these two tables. The /observability
// operator page reads them; the recurring `cleanup-otel-expired` job on the
// file-ingest worker prunes rows older than OTEL_RETENTION_DAYS. Volume is a
// few MB/day (one app per deployment), so plain rows + jsonb beat a dedicated
// columnar store — see docs/observability.md.
// ---------------------------------------------------------------------------

/** A decoded span event (`exception` events carry the stack trace). */
export type OtelSpanEvent = {
  /** ISO timestamp. */
  time: string;
  name: string;
  attributes: Record<string, unknown>;
};

export const otelSpan = pgTable(
  "otel_span",
  {
    /** W3C trace id — 32 lowercase hex chars (OTLP/JSON wire form). */
    traceId: text("trace_id").notNull(),
    /** Span id — 16 lowercase hex chars. */
    spanId: text("span_id").notNull(),
    /** Null for a trace's root span. */
    parentSpanId: text("parent_span_id"),
    name: text("name").notNull(),
    /** OTLP SpanKind without the `SPAN_KIND_` prefix. */
    kind: text("kind", {
      enum: ["unspecified", "internal", "server", "client", "producer", "consumer"],
    }).notNull(),
    /** Resource `service.name` (e.g. `ladan`). */
    service: text("service").notNull(),
    /** Instrumentation-scope name (e.g. `next.js`). */
    scope: text("scope"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }).notNull(),
    durationMs: doublePrecision("duration_ms").notNull(),
    /** OTLP status code without the `STATUS_CODE_` prefix. */
    statusCode: text("status_code", { enum: ["unset", "ok", "error"] }).notNull(),
    statusMessage: text("status_message"),
    /** Decoded span attributes (OTLP AnyValue → plain JSON). */
    attributes: jsonb("attributes").notNull().$type<Record<string, unknown>>(),
    /** Decoded resource attributes minus the extracted `service.name`. */
    resourceAttributes: jsonb("resource_attributes").notNull().$type<Record<string, unknown>>(),
    /** Span events — exception details live here. */
    events: jsonb("events").notNull().$type<OtelSpanEvent[]>(),
  },
  (t) => [
    // Natural composite key doubles as the dedupe guard: an OTLP exporter
    // retry that re-delivers a batch upserts with ON CONFLICT DO NOTHING.
    primaryKey({ columns: [t.traceId, t.spanId] }),
    index("otel_span_started_idx").on(t.startedAt),
    // The trace list pages over root spans newest-first.
    index("otel_span_root_started_idx")
      .on(t.startedAt)
      .where(sql`parent_span_id IS NULL`),
  ],
);

export const otelLog = pgTable(
  "otel_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ts: timestamp("ts", { withTimezone: true }).notNull(),
    /** OTLP severity number 1–24 (5–8 debug, 9–12 info, 13–16 warn, 17–20 error, 21–24 fatal). */
    severityNumber: integer("severity_number").notNull(),
    severityText: text("severity_text"),
    /** Log body — non-string OTLP bodies are JSON-stringified. */
    body: text("body").notNull(),
    traceId: text("trace_id"),
    spanId: text("span_id"),
    service: text("service").notNull(),
    scope: text("scope"),
    attributes: jsonb("attributes").notNull().$type<Record<string, unknown>>(),
    resourceAttributes: jsonb("resource_attributes").notNull().$type<Record<string, unknown>>(),
  },
  (t) => [
    index("otel_log_ts_idx").on(t.ts),
    index("otel_log_severity_ts_idx").on(t.severityNumber, t.ts),
    index("otel_log_trace_idx").on(t.traceId),
  ],
);

// ---------------------------------------------------------------------------
// service / service_collection / service_channel — the operator-facing
// "Tjänst" aggregate (/services): an operator outcome ("Kolada assistant for
// analysts") declared over the existing control plane. A service NEVER
// replaces grants and performs no authorization; channel type, health, and
// readiness are DERIVED from bindings/endpoints at read time — no stored
// status flags. Vendor-neutral by design: no integration-specific columns.
// ---------------------------------------------------------------------------

export const service = pgTable("service", {
  id: uuid("id").primaryKey().defaultRandom(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  /** What the service does, in the operator's words. Optional — nudged, never gated. */
  purpose: text("purpose"),
  /** Who it serves ("handläggare på bygglov"). Optional free text. */
  audience: text("audience"),
  /** The behavior/tool bundles every generated channel must expose. */
  capabilityScope: jsonb("capability_scope")
    .$type<Capability[]>()
    .notNull()
    .default(sql`'["knowledge"]'::jsonb`),
  /**
   * Content-tag slice (avgränsning) of the service's knowledge declaration:
   * controlled-vocabulary keys its channels' retrieval is limited to, ANY-of,
   * matched on the document or its owning source. `NULL` ⇒ no slice (the whole
   * declared corpus). Propagated to every channel grant's
   * `api_key.knowledge_tags` by the channel sync, exactly like the collection
   * set — the service declares, the grant enforces. Empty arrays normalize to
   * NULL at the write path.
   */
  knowledgeTags: text("knowledge_tags").array(),
  /**
   * DCAT publishing config for the service's files surface
   * (`/dcat/{serviceSlug}/…` over the declared knowledge spaces). Null ⇒ off.
   * Replaces the per-endpoint `mcp_server.dcat` for data surfaces; anonymous
   * harvesting requires the service to have a live public (`none`) channel,
   * otherwise a bearer must BE one of the service's channel grants.
   */
  dcat: jsonb("dcat").$type<DcatEndpointConfig | null>(),
  /** The operator responsible for the outcome. Kept when the user is deleted. */
  ownerUserId: uuid("owner_user_id").references(() => user.id, { onDelete: "set null" }),
  /**
   * How the row came to exist: declared by an operator (`created`) or adopted
   * from a pre-existing live grant by the legacy-adoption sweep (`migrated`).
   * A migrated service stays in `attention` until an operator reviews its
   * purpose, audience, access, and destination (`migrationReviewedAt`).
   */
  origin: text("origin", { enum: ["created", "migrated"] })
    .notNull()
    .default("created"),
  /** When a migrated service passed operator review. Null ⇒ unreviewed. */
  migrationReviewedAt: timestamp("migration_reviewed_at", { withTimezone: true }),
  /** Audit-style actor ref of the reviewing operator (label, not an FK). */
  migrationReviewedBy: text("migration_reviewed_by"),
  /** Persisted progress for the resumable operator setup flow. */
  setupState: jsonb("setup_state").$type<ServiceSetupState>(),
  /**
   * Soft lifecycle: an archived service disappears from the working list but
   * keeps its declaration (and never touches the underlying grants/knowledge).
   */
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Per-service runtime policy — WHICH models and retrieval settings the service's
 * channels run on, as opposed to WHAT they may reach (the grant's ceiling).
 * Optional: **no row means the deployment defaults**, which is the normal case
 * and behaves exactly as it did before this table existed.
 *
 * Each model axis is a `(mode, model_id)` pair rather than a nullable id,
 * because null would have to mean two different things. The three modes are
 * distinct operator intents:
 *
 *   - `inherit`  — follow the deployment default, including when that changes.
 *   - `disabled` — the feature is off for this service; the tools that need the
 *                  model are not emitted, even though a default exists.
 *   - `pinned`   — this exact model, regardless of the deployment default.
 *
 * The model references are `restrict`, so a model a service depends on cannot be
 * deleted out from under it; the friendly refusal lives in the providers
 * commands (`getRerankModelUsage` and siblings).
 *
 * Resolution + validation: `src/lib/services/runtime-policy.ts`.
 */
export const serviceRuntimePolicy = pgTable(
  "service_runtime_policy",
  {
    serviceId: uuid("service_id")
      .primaryKey()
      .references(() => service.id, { onDelete: "cascade" }),

    /** Synthesis model: deep_retrieve / overview / deep_research / file qa + summarize. */
    completionMode: text("completion_mode", { enum: RUNTIME_POLICY_MODES })
      .notNull()
      .default("inherit"),
    completionModelId: uuid("completion_model_id").references(() => completionModel.id, {
      onDelete: "restrict",
    }),

    /** Speech-to-text; its presence is what surfaces the audio tools at all. */
    transcriptionMode: text("transcription_mode", { enum: RUNTIME_POLICY_MODES })
      .notNull()
      .default("inherit"),
    transcriptionModelId: uuid("transcription_model_id").references(() => transcriptionModel.id, {
      onDelete: "restrict",
    }),

    /** Groundedness scorer (a completion model). `inherit` ⇒ the helper default. */
    groundednessMode: text("groundedness_mode", { enum: RUNTIME_POLICY_MODES })
      .notNull()
      .default("inherit"),
    groundednessModelId: uuid("groundedness_model_id").references(() => completionModel.id, {
      onDelete: "restrict",
    }),

    /** Reranker for search_knowledge (precise), deep_retrieve and overview. */
    rerankMode: text("rerank_mode", { enum: RUNTIME_POLICY_MODES }).notNull().default("inherit"),
    rerankModelId: uuid("rerank_model_id").references(() => rerankModel.id, {
      onDelete: "restrict",
    }),

    /**
     * Operator-fixed provenance floor (Biba integrity). `NULL` ⇒ no floor; a
     * caller may RAISE it per query via `filters.authority_floor` but never
     * lower it. See `src/lib/authority/tiers.ts`.
     */
    authorityFloor: text("authority_floor", { enum: AUTHORITY_TIER_VALUES }),
    /** Collapse a tier-spanning result set to its highest tier present. */
    noMix: boolean("no_mix").notNull().default(false),
    /**
     * Percentage of synthesized answers that get groundedness-scored. `NULL` ⇒
     * inherit the tool default (every answer).
     */
    groundednessSamplePercent: smallint("groundedness_sample_percent"),
    /**
     * Attach the interactive MCP Apps result cards to `search_knowledge`.
     * `NULL` ⇒ inherit (off).
     */
    resultUi: boolean("result_ui"),

    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // A pinned axis must name a model, and a non-pinned one must not carry a
    // stale id — otherwise "inherit" and "pinned" become indistinguishable in
    // the row and the resolver would have to guess.
    check(
      "service_runtime_policy_completion_pin",
      sql`(${t.completionMode} = 'pinned') = (${t.completionModelId} IS NOT NULL)`,
    ),
    check(
      "service_runtime_policy_transcription_pin",
      sql`(${t.transcriptionMode} = 'pinned') = (${t.transcriptionModelId} IS NOT NULL)`,
    ),
    check(
      "service_runtime_policy_groundedness_pin",
      sql`(${t.groundednessMode} = 'pinned') = (${t.groundednessModelId} IS NOT NULL)`,
    ),
    check(
      "service_runtime_policy_rerank_pin",
      sql`(${t.rerankMode} = 'pinned') = (${t.rerankModelId} IS NOT NULL)`,
    ),
    check(
      "service_runtime_policy_sample_percent_range",
      sql`${t.groundednessSamplePercent} IS NULL OR (${t.groundednessSamplePercent} >= 0 AND ${t.groundednessSamplePercent} <= 100)`,
    ),
  ],
);

/** The knowledge policy a service declares. Every space contributes equally. */
export const serviceCollection = pgTable(
  "service_collection",
  {
    serviceId: uuid("service_id")
      .references(() => service.id, { onDelete: "cascade" })
      .notNull(),
    collectionId: uuid("collection_id")
      .references(() => collection.id, { onDelete: "cascade" })
      .notNull(),
    /**
     * Destination preselected when the operator adds new content. This is an
     * authoring convenience only — it does not rank retrieval or ownership.
     * At most one attachment per service may be true.
     */
    isContentDefault: boolean("is_content_default").notNull().default(false),
    attachedAt: timestamp("attached_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.serviceId, t.collectionId] }),
    uniqueIndex("service_collection_one_content_default")
      .on(t.serviceId)
      .where(sql`${t.isContentDefault} = true`),
  ],
);

/**
 * A channel connects ONE grant to ONE service (the grant is the credential a
 * tool presents; the channel is the operator-facing "where this service is
 * available" row). Globally unique per grant — a grant serves at most one
 * service. Destination and sync state stay derived from
 * `grant_target_binding`; deleting the row detaches, never revokes.
 */
export const serviceChannel = pgTable(
  "service_channel",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    serviceId: uuid("service_id")
      .references(() => service.id, { onDelete: "cascade" })
      .notNull(),
    apiKeyId: uuid("api_key_id")
      .references(() => apiKey.id, { onDelete: "cascade" })
      .notNull(),
    /** Operator-facing label ("Eneo — analysrummet"), independent of the grant name. */
    label: text("label").notNull(),
    /**
     * Opaque, URL-safe public token — the `{channelRef}` in
     * `/mcp/runtime/{channelRef}`, this channel's derived MCP endpoint. NOT the
     * row's uuid: the URL is handed to an integration, so it must leak no
     * internal identifier and stay re-pointable. Minted by `mintChannelRef()`
     * (`src/lib/runtime/channel-ref.ts`). See docs/runtime-endpoint.md.
     */
    channelRef: text("channel_ref").notNull(),
    /**
     * How callers authenticate at this channel's runtime URL, set at publish
     * from the destination choice:
     *   - `api_key`          — the integration installs the channel's own
     *     bearer. Also serves the REST/OpenAPI projection.
     *   - `enterprise_oauth` — the destination brokers per-user tokens against
     *     Ladan's embedded AS, with the channel URL as the OAuth audience. The
     *     channel's grant supplies the ceiling and the ABAC bindings.
     *   - `none`             — anonymous public surface (`public_mcp`
     *     destination). No credential is required or accepted as meaningful;
     *     the channel's grant exists purely as the enforcement row supplying
     *     the ceiling, and its bearer is never revealed. Publish-gated on
     *     public-only content sensitivity and no session-intake capabilities.
     *     Also serves the REST/OpenAPI projection.
     */
    credentialMode: text("credential_mode", { enum: ["api_key", "enterprise_oauth", "none"] })
      .notNull()
      .default("api_key"),
    /**
     * OAuth scopes an `enterprise_oauth` channel requires, with the same
     * tri-state as `mcp_server.required_scopes` had: NULL inherits the
     * deployment's `OAUTH_DEFAULT_SCOPES`, an explicit empty array means "any
     * valid token, no scope check". Ignored by the other credential modes.
     * The landing spot for endpoint-migration re-homing — no operator UI yet.
     */
    requiredScopes: jsonb("required_scopes").$type<string[] | null>(),
    /**
     * Operator intent. This must not be inferred from whether provisioning has
     * succeeded: a managed channel that is waiting is still a managed channel,
     * not a direct MCP connection.
     */
    mode: text("mode", {
      enum: ["direct_mcp", "managed_integration"],
    })
      .notNull()
      .default("direct_mcp"),
    /**
     * Vendor-neutral publication intent — the destination the operator chose,
     * persisted BEFORE the external provisioning call so a failed attempt
     * stays visible and retryable instead of vanishing with the thrown error.
     * Normalized config only, never secrets (the connection row owns those).
     * Null for `direct_mcp` channels (nothing to provision). Live sync state
     * stays derived from `grant_target_binding` — this column is what SHOULD
     * be provisioned, the binding is what IS.
     */
    publicationTarget: jsonb("publication_target").$type<ProvisionGrantTarget | null>(),
    /** Captured labels used by the operator UI without a live vendor call. */
    publicationPresentation: jsonb(
      "publication_presentation",
    ).$type<ServicePublicationPresentation | null>(),
    /** The most recent external operation attempted for this channel. */
    lastOperation: text("last_operation", { enum: ["publish", "sync", "unpublish"] }),
    /** Last time an external channel operation was attempted. */
    lastOperationAttemptAt: timestamp("last_operation_attempt_at", { withTimezone: true }),
    /** Error from the last external operation. Null after success. */
    lastOperationError: text("last_operation_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("service_channel_api_key_uq").on(t.apiKeyId),
    uniqueIndex("service_channel_ref_uq").on(t.channelRef),
    index("service_channel_service_idx").on(t.serviceId),
  ],
);

/**
 * `space` / `assistant`: Eneo surfaces Ladan enabled the registration on.
 * `personal_chat`: every user's personal assistant, via Eneo's tenant-wide
 * governance policy (`targetRef` is the policy scope, one row per channel).
 * `server_duplicate`: a foreign server entry pointing at the channel's URL.
 */
export const CHANNEL_ENABLEMENT_KINDS = [
  "space",
  "assistant",
  "personal_chat",
  "server_duplicate",
] as const;
export type ChannelEnablementKind = (typeof CHANNEL_ENABLEMENT_KINDS)[number];

export const CHANNEL_ENABLEMENT_ORIGINS = ["ladan", "discovered", "adopted"] as const;
export type ChannelEnablementOrigin = (typeof CHANNEL_ENABLEMENT_ORIGINS)[number];

/**
 * Where a managed channel's registered server is enabled at the destination —
 * one row per surface, mirroring the vendor's own model (Eneo registers a
 * server GLOBALLY; spaces and assistants merely enable/disable it). The
 * channel is the connection (one grant, one registration); these rows are its
 * reach:
 *
 * - `kind`: `space` and `assistant` are real enablements (`parentRef` ties an
 *   assistant to its space); `server_duplicate` records a copied registration
 *   on the same runtime URL found by the sweep — reach, but not a surface.
 * - `origin`: `ladan` rows were enabled by Ladan's own provisioning;
 *   `discovered` rows were found at the destination by the upstream sweep and
 *   await the operator's decision; `adopted` is a discovered row the operator
 *   approved as intended reach (the acknowledgment that survives re-sweeps).
 * - `wired`: whether the last destination read still saw the enablement in
 *   place — the per-row "Finns hos mottagaren"/"Bortkopplad" the probe keeps
 *   current. Discovered/adopted rows flip back off the list when a sweep no
 *   longer finds them wired.
 * - `acknowledgedAt/By`: the per-SPACE access acknowledgment (who reaches the
 *   service is governed by that space's membership). Assistants inside an
 *   acknowledged space inherit it and carry null here.
 */
export const channelEnablement = pgTable(
  "channel_enablement",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => serviceChannel.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: CHANNEL_ENABLEMENT_KINDS }).notNull(),
    /** Vendor ref: the Eneo space/assistant id, or the duplicate server's id. */
    targetRef: text("target_ref").notNull(),
    /** Display name captured at enable/adopt/discovery time. */
    name: text("name"),
    /** The parent space's vendor ref, for assistant rows. */
    parentRef: text("parent_ref"),
    /** True when Ladan created the underlying vendor object during enable. */
    created: boolean("created").notNull().default(false),
    origin: text("origin", { enum: CHANNEL_ENABLEMENT_ORIGINS }).notNull().default("ladan"),
    wired: boolean("wired").notNull().default(true),
    acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
    acknowledgedBy: text("acknowledged_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("channel_enablement_uq").on(t.channelId, t.kind, t.targetRef),
    index("channel_enablement_channel_idx").on(t.channelId),
  ],
);

/**
 * An installed bundle — a versioned, signed package that configures this
 * instance for a vertical ("Svensk kommun"). Applied by REPLICATION, never
 * proxying: everything a bundle carries lands as ordinary Ladan rows.
 *
 * A bundle produces RAW MATERIAL only. Installing it never creates a grant,
 * publishes a channel, or connects an integration — the chain strip leads the
 * operator onward from there.
 */
export const bundle = pgTable(
  "bundle",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Reverse-DNS bundle id from the manifest, e.g. `se.oddlyeven.kommun`. */
    key: text("key").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull(),
    publisherName: text("publisher_name").notNull(),
    /** sha256 of the publisher's raw Ed25519 key — what the trust store pins. */
    publisherFingerprint: text("publisher_fingerprint").notNull(),
    installedVersion: text("installed_version").notNull(),
    installedManifest: jsonb("installed_manifest").$type<BundleManifestJson>().notNull(),
    /** A staged newer version awaiting review; null when up to date. */
    availableVersion: text("available_version"),
    availableManifest: jsonb("available_manifest").$type<BundleManifestJson>(),
    /**
     * Where updates would be fetched from. v1 installs by file import only, so
     * this is recorded and never dialled — the fetcher lands with the channel
     * slice.
     */
    channelUrl: text("channel_url"),
    /** Placeholder for the paid kunskapsprenumeration; unused by the free engine. */
    entitlement: jsonb("entitlement"),
    signatureState: text("signature_state", { enum: BUNDLE_SIGNATURE_STATES }).notNull(),
    /** Set when installed unverified: who acknowledged the air-gap import. */
    acknowledgedBy: text("acknowledged_by"),
    installedAt: timestamp("installed_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("bundle_key_uq").on(t.key)],
);

/**
 * One bundle-owned resource and its place in the three-way update engine.
 *
 * `appliedFingerprint` / `appliedSnapshot` are the **base** leg: what the last
 * apply (or adopt, or "keep our version") recorded. The engine compares base
 * against the incoming manifest digest (upstream) and against a freshly
 * recomputed canonical (local) — all three produced by the same per-kind
 * canonicalizer in `src/lib/bundles/fingerprint.ts`.
 *
 * "Keep our version" ADVANCES the base without changing the local row. That is
 * what stops the dpkg-conffile nagging: the operator is re-prompted only if
 * upstream changes again.
 */
export const bundleResource = pgTable(
  "bundle_resource",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bundleId: uuid("bundle_id")
      .notNull()
      .references(() => bundle.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    /** Stable key within the bundle — the reconciliation key across versions. */
    resourceKey: text("resource_key").notNull(),
    /** Selection group; a declined group's future members do not auto-add. */
    groupKey: text("group_key").notNull(),
    title: text("title").notNull(),
    state: text("state", { enum: BUNDLE_RESOURCE_STATES }).notNull().default("managed"),
    /** Which table the resource landed on, and the row's id as text. */
    targetType: text("target_type", { enum: BUNDLE_TARGET_TYPES }),
    targetId: text("target_id"),
    /** Bundle version whose content the base leg represents. */
    appliedVersion: text("applied_version"),
    appliedFingerprint: text("applied_fingerprint"),
    appliedSnapshot: jsonb("applied_snapshot"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("bundle_resource_key_uq").on(t.bundleId, t.resourceKey),
    index("bundle_resource_state_idx").on(t.bundleId, t.state),
    index("bundle_resource_target_idx").on(t.targetType, t.targetId),
  ],
);

/**
 * Publishers the operator has trusted beyond the key pinned in code. Added by
 * confirming a fingerprint, distro-keyring style — a key that arrives with the
 * artifact it signs is not a trust root.
 */
export const bundlePublisher = pgTable(
  "bundle_publisher",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** sha256 of the raw Ed25519 public key. */
    fingerprint: text("fingerprint").notNull(),
    name: text("name").notNull(),
    /** Raw Ed25519 public key, base64. */
    publicKey: text("public_key").notNull(),
    trustedAt: timestamp("trusted_at", { withTimezone: true }).notNull().defaultNow(),
    /** Audit-style actor ref of the confirming operator (label, not an FK). */
    trustedBy: text("trusted_by"),
  },
  (t) => [uniqueIndex("bundle_publisher_fingerprint_uq").on(t.fingerprint)],
);

// ---------------------------------------------------------------------------
// `chunk_embedding_{dim}` tables are NOT defined here. They're created at
// runtime (lazily, on first registration of an embedding_model with that dim)
// by `src/lib/db/chunk-embedding-tables.ts`. Read/write queries against them
// are built with `sql` template literals because the table name is dynamic.
// ---------------------------------------------------------------------------
