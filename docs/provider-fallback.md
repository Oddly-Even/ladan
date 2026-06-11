# Same-model provider fallback

A model row in Ladan can hold a **standby provider credential**: a second provider serving the exact same model. When the active provider has an outage or degrades, three layers keep retrieval alive:

1. **Per-call rescue** (automatic): an embedding call that fails with a provider fault is retried once on the standby, so a search that would have errored succeeds anyway.
2. **Detection** (automatic): repeated faults raise a dashboard banner naming the failing model.
3. **Swap** (one click, human): the operator exchanges active and standby. Swapping back is the same click.

Available for embedding and transcription models (rescue and detection are embedding-only — that is where a failed call errors a live conversation).

Source: `src/lib/providers/embedding-models.ts`, `src/lib/providers/transcription-models.ts`, `src/lib/providers/embedding-probe.ts`, `src/lib/providers/resilient-embedder.ts`, `src/lib/providers/provider-faults.ts`.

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

## Per-call rescue and fault detection

Every embedding client is wrapped (`resilient-embedder.ts`). When a call fails with a **classified provider fault** — 408/429/5xx, a request that never got an HTTP answer, a timeout, or a connection-level error — and the model has a standby, the same call is retried once on the standby credential. Auth and validation errors (401/403/404/422) never trigger the rescue: failing over on a 401 would mask a rotated key.

Each fault also bumps a consecutive-fault streak per model in the shared Redis (web and workers feed the same counter); the first successful primary call clears it. At 3 consecutive faults the dashboard shows a warning banner naming the model, whether calls are being rescued, and a pointer to /providers. The flags are fail-open: a Redis hiccup never breaks an embed call.

**The swap stays a human decision.** Ladan deliberately does not flip the active credential by itself: self-mutating configuration during an incident is harder to reason about than a banner plus a one-click swap, and the rescue already keeps retrieval working while the operator decides. The rescue does pay one failed primary attempt per call while the banner is up — swapping removes that latency.
