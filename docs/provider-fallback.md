# Same-model provider fallback

A model row in Ladan can hold a **standby provider credential**: a second provider serving the exact same model. When the active provider has an outage or degrades, the operator swaps to the standby with one click. Swapping exchanges the active and standby credentials on the row, so swapping back is the same click. Available for embedding and transcription models.

Source: `src/lib/providers/embedding-models.ts`, `src/lib/providers/transcription-models.ts`, `src/lib/providers/embedding-probe.ts`.

## Why same-model only

Vectors in the derived search tables are keyed by the embedding model row. A replacement provider must serve the exact same weights or every existing vector becomes garbage against new queries. The standby mechanism therefore never changes the model identity (`model_name`, dim, prefixes). It only changes which credential the calls go through. Chat models are out of scope: any chat model can answer, and per-grant model overrides already cover that case.

## The same-weights probe (embeddings)

Saving an embedding standby runs a probe: a few mixed-language fixture strings are embedded through BOTH credentials. The probe requires identical dimensions and a cosine similarity of at least 0.99 for every string. The same weights behind two hosts score close to 1.0. Quantization differences land around 0.995. A different model fails far below the bar and is rejected at configuration time with the measured similarity in the error.

The probe runs again before every swap. The handful of probe tokens is not recorded in the usage ledger and is not gated by cost caps.

Transcription standbys save without a probe. Transcripts are not identity-keyed, so the operator vouches that both providers host the same model.

## Operating it

- **Configure**: open the model's edit dialog on `/providers`. The "Standby provider" section picks any other credential. Models with a standby show a badge in the list.
- **Swap**: the "Swap now" button in the same section, or the `swap_embedding_model_provider` / `swap_transcription_model_provider` management MCP ops. The swap is atomic and immediately effective for new calls. In-flight calls finish on the old provider.
- A manual swap clears `failover_at`, the marker reserved for the future automatic-failover phase.
- Swaps and standby changes are audited as `admin.model.swap_provider` and `admin.model.set_standby`, with the probe's measured similarity in the audit params.

## Constraints

- The standby must differ from the active credential (DB CHECK).
- One standby per model. Chains of fallbacks are intentionally not supported.
- If the same wire model is also registered as a separate model row under the standby credential, the swap is rejected with a pointer to delete the duplicate. The standby mechanism replaces the two-row pattern.

## Not yet built

Automatic failover (classify provider faults, retry a failing batch on the standby, flip after repeated faults with a dashboard banner) is planned as a follow-up phase. Until then the swap is a manual, operator-driven action.
