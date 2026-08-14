# Data sensitivity (which model may process which data)

Ladan tags every source with a confidentiality tier and every provider credential with a
data-locality. A gate compares the two. An external reranker (OpenAI, Anthropic) never
receives chunks from a collection of restricted documents. This is the Bell-LaPadula dual
of [authority tiers](authority-tiers.md). Authority gates a retrieval floor ("no read
down", what surfaces). Sensitivity gates an egress ceiling ("no write up", what leaves to
a model).

The two axes are orthogonal. A published statute is high-integrity and public. An
unratified internal draft is low-integrity and confidential. You cannot derive one from
the other, so they are separate columns built on one ordered-label primitive in
`src/lib/lattice/`.

## The two ladders

Data sensitivity, on sources and documents, highest first:

| Level          | Rank | Meaning                                                |
| -------------- | ---- | ------------------------------------------------------ |
| `restricted`   | 4    | Most sensitive. Only self-hosted models may touch it.  |
| `confidential` | 3    | Sensitive internal material. Explicit operator action. |
| `internal`     | 2    | Operator-provided, not for the public                  |
| `public`       | 1    | Open data, public web                                  |

Model data-locality, on a provider credential, highest trust first:

| Locality       | Meaning                                               |
| -------------- | ----------------------------------------------------- |
| `self_hosted`  | In-house or on-prem. Data never leaves your machines. |
| `eu_sovereign` | EU-jurisdiction, GDPR-bound managed endpoint          |
| `external`     | Third-party vendor API (OpenAI, Anthropic, a gateway) |

## The clearance mapping

Each locality clears data up to one sensitivity level. This is the one policy table. The
operator tunes trust by setting a credential's locality, not by editing the mapping.

| Locality       | Clears up to   |
| -------------- | -------------- |
| `external`     | `public`       |
| `eu_sovereign` | `confidential` |
| `self_hosted`  | `restricted`   |

`restricted` is self-hosted-only. Even an EU-sovereign third party is refused. The gate
admits a model when `rank(clearance) >= rank(sensitivity)`.

## Where the labels live

`data_source.sensitivity` is the source of truth. It denormalizes onto every
`source_document` the source owns. The column is not part of any content hash, so
re-labelling a source never re-embeds it. `uploaded_file.sensitivity` carries a per-file
value that the ingest worker copies onto the file's `source_document`.
`provider_credential.data_locality` carries a credential's trust.

## Automatic defaults, operator confirmation

The matching is fully automatic. The labels are semi-automatic.

- Model trust auto-defaults from the provider kind. Every credential starts `external`,
  including `openai-compatible`. A base URL can still proxy a US gateway, so Ladan does not
  auto-trust it. The operator raises the locality after confirming the endpoint is in-house
  or EU-sovereign.
- Data sensitivity defaults by source kind. Operator-provided private data (uploads, push,
  curated) starts `internal`. Openly crawled material (web, datasets) starts `public`.
  `confidential` and `restricted` are always an explicit operator action. A wrong
  confidentiality guess is a leak, so Ladan never silently downgrades. Operators only lower
  a level with intent.

## The gate (warn and override)

The gate is advisory. A clearance violation surfaces a warning. The operator proceeds if
the risk is acceptable. The setters and model assignments that carry the override are
audited through the normal command layer.

Enforcement points, each comparing a model's locality against the relevant data
sensitivity:

- Embedding model against a collection. The collection detail page warns when the pinned
  embedding model is under-cleared for the most sensitive document the collection holds.
  This is the highest-leverage gate. The embedding model touches every document at ingest
  and has no fallback.
- Rerank model against an endpoint. Reranking ships candidate text to the model at query
  time. The rerank span records `ladan.model.data_locality` and `ladan.model.clearance`. A
  trace query for `ladan.model.data_locality = external` surfaces reranks that left your
  infrastructure.
- Completion model against an endpoint, for synthesis and chat.
- Transcription model against an upload.
- Standby credential against the active one. The standby picker and the swap row on the
  model dialog warn when the reserve credential's clearance is lower than the active
  credential's. The same-weights probe proves the standby serves the same model, not that
  the data stays in the same place, so a swap would otherwise downgrade clearance silently.

## Setting the labels

Set a source's sensitivity from the Sources table (Set sensitivity) or over MCP with
`set_source_sensitivity`. Both run the same command. It updates `data_source.sensitivity`
and re-labels every `source_document` the source owns in one transaction. No re-embed and
no reconcile run, because the gate reads the level live.

Uploaded files carry a per-file level. Set it from the file row's Classification action in
the collection source catalog, or over MCP with `set_file_sensitivity`. The command updates
`uploaded_file.sensitivity` and re-labels the file's ingested document in one transaction.
Remember the upload default is `internal`, so a public file in an otherwise public
collection needs an explicit downgrade to clear an `external` embedding model.

Set a credential's data-locality from the provider credential dialog (create or edit). It
shows on the credential row as a badge. `external` carries a cloud glyph as a quiet "data
leaves your infrastructure" marker.

## Worked example: an external reranker on confidential docs

A collection of internal HR documents holds content at `confidential`. An eval arm's
`rerankOverride` points at an OpenAI reranker whose credential is `external`, which
clears only `public`. The confidentiality gate refuses to send the confidential chunks
to it. Mark the same collection `restricted` and the gate refuses any non-self-hosted
model. (The live runtime surface currently runs no reranker at all — the per-endpoint
rerank binding died with the template generation.)

Source: `src/lib/lattice/ordered-label.ts`, `src/lib/confidentiality/levels.ts`,
`src/lib/confidentiality/gate.ts`, `src/lib/confidentiality/sql.ts`,
`src/lib/confidentiality/checks.ts`, `src/lib/mcp/rerank-service.ts`,
`src/lib/commands/sources.ts`, `src/lib/commands/uploaded-files.ts`,
`src/lib/providers/credentials.ts`.
