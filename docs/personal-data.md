# Personal data and GDPR

Each organization that runs Ladan is the data controller for the content it indexes and the questions its users ask. Ladan is a tool in that processing, so the operator must be able to explain what data the system uses, why, what role the AI components play, and what the consequences are for data subjects. The Swedish DPA's guidance on AI and the right to information ([IMY: Svarta lådan och rätten till information](https://www.imy.se/verksamhet/dataskydd/innovationsportalen/vagledning-om-gdpr-och-ai/gdpr-och-ai/svarta-ladan-och-ratten-till-information/)) frames that duty as a six-point checklist. This page maps each point to the Ladan feature that supports it, then documents the personal-data scan, the erasure chain, and the retention windows.

## The IMY checklist, mapped

1. **Avoid automated decisions.** Ladan makes none. It retrieves passages, cites sources, and (in the synthesis tools) drafts grounded text. Decisions stay with the consuming assistant's human user and the operator. There is no scoring, ranking, or classification of individuals anywhere in the product.
2. **Consider data subject rights at development and use.** Erasure reaches every tier: delete one crawled page, one pushed document, one uploaded file, or a whole source, and the chunks and search vectors cascade with it. The cached embedding of deleted text is purged on a schedule. See "Erasing content" below. The PII scan (next section) gives operators the inventory the rights requests start from.
3. **Take technical and organizational measures.** The hash-chained append-only [audit log](./observability.md) records every operator mutation and every MCP tool call with redacted parameters. Personnummer, emails, and secret-shaped strings are masked before anything lands in the audit log, the query log, or exported telemetry. Roles gate every operation, secrets are AES-256-GCM encrypted at rest, and untrusted code/SQL runs [sandboxed](./sandboxing.md).
4. **Follow the model to understand how results are produced.** Every embedding, completion, rerank, and transcription model is a registered row with a provider, a wire-level model name, and pricing. Every provider call lands a `usage_event` with model, tokens, latency, and cost, rolled up on the `/costs` page. Which model produced which search result is never ambiguous: the search table identity encodes the model.
5. **Test and document how input data affects results.** Every retrieval and synthesis answer carries citations back to the source documents. The [query log](./insights.md) records each question (redacted) together with the sources that were returned for it, so "which inputs produced this output" survives as a first-class record. Groundedness scoring measures how well synthesized answers stick to their sources, and the [evaluation harness](./evaluation.md) tests retrieval quality against operator-defined question sets.
6. **Document conclusions.** The audit log, the query log, the insights clusters, and (when enabled) the OpenTelemetry traces are the standing documentation. Audit rows carry the trace id, so a compliance question about one call links to its full call tree.

## Finding personal data in the corpus

Ladan scans every ingested document for personal data at write time. The scan is pure pattern matching plus checksum validation. No LLM is involved, so it is deterministic, free, and runs on every crawl, upload, and push without configuration. It runs on the extracted markdown (Readability main content for crawled pages, extractor output for files), the exact text that gets chunked, embedded, and served as search results, so page chrome and footers are already stripped.

**Detected kinds:**

- **Personnummer** and **samordningsnummer** (Swedish personal identity and coordination numbers): a broad digit-candidate pass followed by full validation via the [`personnummer`](https://github.com/personnummer/js) package. Luhn checksum, date validity, 10- and 12-digit forms, and the `+` century separator all apply, so invoice numbers, organisationsnummer, and random digit runs do not flag.
- **Email addresses**: the same pattern the audit redactor masks with.

**Deliberate non-goal: phone numbers.** Swedish phone formats have no checksum and overlap with bankgiro and OCR references, and municipal pages list office numbers everywhere. Flagging them would mark nearly every page and destroy the signal.

**What is stored:** two columns on the document row.

- `pii_counts` holds per-kind unique-match counts, e.g. `{"personnummer": 2, "email": 5}`, excluding [safe-listed values](#safe-values). It backs the badges and filters: a document whose only matches are safe counts as clean.
- `pii_matches` holds the canonical matched values per kind, e.g. `{"email": ["kontakt@example.se"]}`. This is the per-document slice of the deployment-wide PII register: the Compliance page and the `list_pii_identifiers` op aggregate it, and a partial GIN index (`jsonb_path_ops`) serves the reverse lookup "every document containing identifier X". Identity numbers are stored century-resolved (`19121212-1212`), emails lowercased, so the 10- and 12-digit spellings of one number are one register entry.

Storing the values is a deliberate trade-off. The register is itself a table of personal data, and a register of personnummer is sensitive by nature. It exists because the data-subject workflows start from exactly this lookup: an erasure or access request names an identifier, and the operator needs every document that contains it. Treat the register accordingly: it is visible only to authenticated operators (`read Source`), it never leaves the deployment through any MCP knowledge tool, and erasing a document erases its register entry with it (the column lives on the document row).

**Where it surfaces:**

- The **Compliance → Personal data** page (`/compliance/personal-data`): one list split into a **Flagged** tab (identifiers the scan matched that are not yet trusted) and a **Trusted** tab (the safe list), each carrying a count. A flagged row expands to show the value **in its context**: one card per document with the value highlighted in its surrounding text, the source kind, the collection and date, and the nearest section heading (`Avsnitt "…"`). The snippet and the heading are derived on read from `source_document.raw_text` (no occurrence data is stored at scan time), so they always reflect the current content. The first 10 occurrences show inline, with a link to the full paginated list at `/compliance/personal-data/documents`. CSV/tabular sources are not PII-scanned, so a per-cell row/column locator is intentionally not shown.
- The crawl source detail page badges flagged pages and offers a "pages containing personal data" filter, narrowable to one kind (`?pii=any|personnummer|samordningsnummer|email`). The push source document panel has the same badge plus per-kind filter chips.
- Management MCP ops: `list_pii_identifiers` (the register), `list_pii_identifier_documents` (drill-down by value), and `list_documents_with_pii` (per-document counts inventory, optionally per collection and per kind).

**Backfill:** documents written before the register existed have `pii_matches = NULL` (and pre-scan rows also `pii_counts = NULL`). The dashboard's "Personal-data scan" panel shows how many such rows remain and queues the sweep as the `pii-backfill` job on the file-ingest worker. The management MCP op `backfill_pii` does the same, and `bun run pii:backfill` runs the same pass inline from a shell. The sweep is idempotent and restartable. If you ran the backfill before the register existed, run it once more: the cursor moved from `pii_counts` to `pii_matches`, so already-counted rows get their register entry too.

## Masking in indexed content

Detection alone leaves the number searchable until an operator acts. Masking removes it from the searchable surface: the kinds listed in `PII_MASK_KINDS` (default `personnummer,samordningsnummer`) are replaced with a Swedish placeholder (`[maskerat personnummer]`) in everything derived from the document. The page stays indexed and searchable, but the number never reaches a chunk, an embedding, or an LLM answer.

**Storage model.** Masking is a non-destructive pipeline step:

- `source_document.raw_text` always holds the unmodified original.
- `masked_text` holds the masked variant, set only when masking changed something (most rows stay NULL).
- Chunking, embedding, the push drain, the model-migration resplit, and LLM-facing document reads (`get_document`) all use `COALESCE(masked_text, raw_text)` (`indexedTextSql`). The operator preview deliberately shows the original so the flagged matches are reviewable.
- `pii_mask_config` stamps each row with the setting its mask was computed under, so reapplying masking only touches rows that actually need it.

Details:

- Only validated matches are masked (same Luhn + date gate as the scan), so invoice numbers and organisationsnummer pass through untouched.
- Emails are not masked by default: contact addresses are real content on municipal pages and often the answer to the question. Add `email` to `PII_MASK_KINDS` to mask them too. An empty value disables masking.
- [Safe-listed values](#safe-values) are never masked, regardless of `PII_MASK_KINDS`.
- Masking is deterministic, so unchanged-content detection keeps working across re-crawls and re-pushes, and counts always come from the original text.

**Remasking after a settings change.** Because the original is kept, changing `PII_MASK_KINDS` (in either direction, including unmasking) rebuilds retroactively. The `pii-remask` job on the file-ingest worker runs once at every worker start (a config change requires a restart, so it follows automatically) and on demand from the dashboard's "Personal-data masking" panel or the management MCP op `remask_pii`. The pass examines only rows whose `pii_mask_config` differs from the current setting:

- Crawled pages and feed entries are re-chunked and re-embedded from the new mask immediately.
- Push documents flip back to `pending` and the drain job rebuilds them.
- File and e-service documents get the new `masked_text` for document-level reads right away, but their chunks carry locators or harvest-time structure that markdown alone cannot rebuild. They refresh on the next crawl run or file re-ingest. The job logs how many rows are in that state.

Source: `src/lib/pii/scan.ts` (`maskPii`, `maskedTextOrNull`, `maskConfigKey`), `src/lib/pii/remask.ts`, `src/lib/pii/mask-extraction.ts`, `src/lib/indexer/embed-persist.ts` (the crawl-page masking step), `src/lib/indexer/process-crawl-file.ts`, `src/lib/files/process-file-ingest.ts`, `src/lib/data-sources/documents.ts`, `src/lib/commands/health.ts` (`enqueuePiiRemaskCommand`).

## Safe values

The scan over-includes on purpose: a shared service mailbox (`kontakt@example.se` on every page footer) or a documentation example personnummer is a valid match but not personal data worth flagging or masking. The **safe list** (`pii_safe_value`) is the operator's vetting record for exactly those values. One global list per deployment.

Effects of a safe value:

- It stops counting toward `pii_counts`, so it no longer flags documents or inflates the badges.
- `maskPii` leaves it readable in chunks, embeddings, and LLM-facing reads, even when its kind is in `PII_MASK_KINDS`.
- `pii_matches` still records it. The value moves to the register's **Trusted** tab instead of being hidden, and that raw record is what lets a later removal find the affected documents again.

Values are canonicalized on entry (any standard personnummer spelling, any email casing) and validated: an invalid checksum or a coordination number entered under `personnummer` is rejected.

**Resync on change.** Both mutations (add and remove) run the same sync: one bulk UPDATE marks every document whose scan matched the value as stale (the GIN containment probe on `pii_matches`), then the `pii-remask` job reconverges them, recomputing the mask, the counts, and re-chunking where the mask actually changed. The UI reports how many documents the change touched. In-flight ingests pick the new list up within seconds (a short-TTL cache), and the resync pass covers anything written under the old list.

**Where to manage it:** the Compliance page, or the management MCP ops `list_pii_safe_values`, `add_pii_safe_value`, `remove_pii_safe_value`. On the page, trusting is one click and reversible, so there is no comment or confirm step: **Mark as trusted** on a flagged row vets it, the **Select all** / bulk action vets several in one sweep, **Add trusted value** (header) vets a value before it ever appears, and **Restore** on the Trusted tab moves a value back to flagged. The `pii_safe_value.comment` column is retained for the MCP `add_pii_safe_value` op but is no longer set from the UI. Mutations are admin-only and audited (`admin.pii.safe_value.create` / `delete`); a bulk trust lands one `create` row for the batch.

Source: `src/lib/pii/safe-list.ts`, `src/lib/pii/register.ts`, `src/lib/commands/compliance.ts`, `src/app/[locale]/(app)/compliance/personal-data/`.

## Erasing content

Deletion propagates through every storage tier:

1. **Find the content.** Start from the Compliance page or `list_pii_identifier_documents` when the request names an identifier (it returns every document containing it). Otherwise use the PII filter on the source's page list, `list_documents_with_pii`, or plain search.
2. **Delete it.** One crawled page: the row menu on the source detail page, or the `delete_crawled_page` management op. One pushed document: `DELETE /api/sources/{id}/documents/{externalId}`. One uploaded file: the collection's file list. A whole source: the source delete. Each lands its own audit row.
3. **The chain cascades.** The document row, its chunks, and its per-collection search vectors (`ce_*` rows) delete in the same transaction via FK cascades. The affected collections reconcile so the derived search tables stay consistent.
4. **Re-crawl protection.** Deleting a crawled page appends its URL to the source's exclude patterns by default, so the next crawl run does not re-ingest it. Feed entries are the exception: they re-appear while they remain in the feed.
5. **Cached vectors.** The Tier-1 `embedding_cache` row of deleted text has no FK on purpose (the cache is content-addressed and shared). The daily `embedding-cache-purge` job on the reconcile worker deletes cache rows no chunk references anymore, after a grace window (`EMBEDDING_CACHE_PURGE_MIN_AGE_HOURS`, default 48 h). The purge is always on. The cache row holds a hash and a vector, never the text itself.

See [Architecture](./architecture.md) for the cascade topology and [Web crawling](./crawling.md) for the per-page delete details.

## What Ladan logs about queries

End-user questions reach Ladan through MCP tool calls and completion endpoints. Three stores see them, all redacted first (personnummer, emails, and secret-shaped strings are replaced with `[REDACTED]` by `src/lib/audit/redact.ts`):

| Store                 | Contents                                                                                                                                                                                                | Retention                                      |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `query_signal`        | Redacted query, tool, hit count, top score, groundedness, returned sources (`QUERY_SIGNAL_RETRIEVED_CAP`, default 20). Opt-in, off by default (`instance_settings.query_tracking_enabled`, fail-closed) | `QUERY_SIGNAL_RETENTION_DAYS`, default 90 days |
| `audit_log`           | Tool call envelope with redacted params, actor, source IP (maskable), trace id                                                                                                                          | Append-only, kept indefinitely (see below)     |
| OTel store (optional) | Full spans and logs for every request, masked by the same redactor on export                                                                                                                            | `OTEL_RETENTION_DAYS`, default 30 days         |

The audit log is deliberately append-only forever: each row is hash-chained to the previous one, so pruning would break tamper evidence. Operators should treat the audit log as part of their own processing inventory. It stores actor references and (unless `AUDIT_MASK_IP` masks them to /24) caller IPs. Document it in the registerförteckning accordingly.

Source: `src/lib/pii/**` (scan, safe list, register, backfill, inventory read), `src/lib/commands/health.ts` (`enqueuePiiBackfillCommand`), `src/lib/indexer/persistence.ts`, `src/lib/files/persistence.ts`, `src/lib/data-sources/documents.ts` (scan hooks), `src/lib/sources/crawl-sources.ts` (`deleteCrawledPage`), `src/lib/reconcile/purge-embedding-cache.ts`, `src/lib/analytics/query-signal.ts`, `src/lib/audit/redact.ts`.
