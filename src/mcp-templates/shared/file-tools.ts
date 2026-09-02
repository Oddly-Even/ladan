/**
 * `fileToolDefs` — the reusable file-tools building block any template can emit
 * to gain file intake. It returns the `TemplateToolDef[]` for a chosen set of
 * consumers, stamping the resolved models / TTL / cap onto the intake tool def
 * (so the upload path can read them — see `FileWorkbenchIngestUrlToolDef`) and
 * onto qa / summarize (as the templates did inline before).
 *
 * "Accepts file uploads" is derived from the presence of the intake kind in a
 * server's materialized tools (`src/lib/mcp/tools/capabilities.ts`), so a
 * template opts into uploads simply by including `"ingest"` here — no template
 * id needs to be added to any allowlist.
 *
 * `file-workbench`, `audio-transcription`, and any opt-in template (e.g.
 * `knowledge`) all go through this one helper so their tool surfaces can't drift.
 */
import type { TemplateToolDef, ToolDescriptionOverridePolicy } from "@/lib/mcp/templates/types";

export type FileToolConsumer =
  | "ingest"
  | "list"
  | "delete"
  | "qa"
  | "summarize"
  | "tabular"
  | "transcribe"
  | "getTranscript"
  | "transcriptionStatus"
  | "audioMetadata";

export type FileToolDefsOpts = {
  /** Which tools to emit, in the order the server should expose them. */
  consumers: FileToolConsumer[];
  /** Embedding model uploaded files are chunked + embedded with. Required whenever `ingest` is present. */
  embeddingModelId: string;
  /** Completion model for qa / summarize. Required iff `qa` or `summarize` is requested. */
  completionModelId?: string;
  /** Optional completion model that scores qa answers for groundedness. */
  groundednessModelId?: string;
  /** Fraction of qa answers to score for groundedness, 0..1 (default 1). */
  groundednessSampleRate?: number;
  /** Transcription model — set ONLY for audio servers; its presence is what lets the upload gate accept audio. */
  transcriptionModelId?: string;
  /** Collection ids blended into qa retrieval alongside uploaded files. */
  pinnedCollectionIds?: string[];
  fileTtlHours?: number;
  maxFilesPerSession?: number;
  /** Host-scope files (no session). Applied uniformly to every emitted tool. */
  skipSessionCheck?: boolean;
  /**
   * Rich result-UI policy (`resultUi` axis): attach the tabular-results MCP
   * App to the emitted `query_table` tool. Grid-less consumers are unaffected.
   */
  resultUi?: boolean;
  /** Description-override policy applied to every emitted tool. Defaults to static (operator/helper copy off). */
  descriptionOverride?: ToolDescriptionOverridePolicy;
  /** Per-consumer wire-name overrides (e.g. audio's `ingest_audiofiles`). */
  names?: Partial<Record<FileToolConsumer, string>>;
  /** Custom title/description for the intake tool (audio ships its own copy). */
  ingestTitle?: string;
  ingestDescription?: string;
};

const STATIC_TOOL_DESCRIPTION: ToolDescriptionOverridePolicy = {
  enabled: false,
  helperGeneration: false,
};

export function fileToolDefs(opts: FileToolDefsOpts): TemplateToolDef[] {
  const {
    consumers,
    embeddingModelId,
    completionModelId,
    groundednessModelId,
    groundednessSampleRate,
    transcriptionModelId,
    pinnedCollectionIds = [],
    fileTtlHours,
    maxFilesPerSession,
    skipSessionCheck = false,
    resultUi = false,
    descriptionOverride = STATIC_TOOL_DESCRIPTION,
    names = {},
    ingestTitle,
    ingestDescription,
  } = opts;

  const defs: TemplateToolDef[] = [];
  for (const consumer of consumers) {
    switch (consumer) {
      case "ingest":
        defs.push({
          kind: "ingest_url",
          name: names.ingest ?? "ingest_urls",
          ...(ingestTitle ? { title: ingestTitle } : {}),
          ...(ingestDescription ? { description: ingestDescription } : {}),
          skipSessionCheck,
          embeddingModelId,
          ...(transcriptionModelId ? { transcriptionModelId } : {}),
          ...(fileTtlHours !== undefined ? { fileTtlHours } : {}),
          ...(maxFilesPerSession !== undefined ? { maxFilesPerSession } : {}),
          descriptionOverride,
        });
        break;
      case "list":
        defs.push({
          kind: "list_files",
          name: names.list ?? "list_files",
          skipSessionCheck,
          descriptionOverride,
        });
        break;
      case "delete":
        defs.push({
          kind: "delete_file",
          name: names.delete ?? "delete_file",
          skipSessionCheck,
          descriptionOverride,
        });
        break;
      case "qa":
        defs.push({
          kind: "file_workbench_qa",
          name: names.qa ?? "qa",
          pinnedCollectionIds,
          embeddingModelId,
          completionModelId: completionModelId ?? "",
          ...(groundednessModelId ? { groundednessModelId } : {}),
          ...(groundednessSampleRate !== undefined ? { groundednessSampleRate } : {}),
          skipSessionCheck,
          ...(resultUi ? { resultUi: true } : {}),
          descriptionOverride,
        });
        break;
      case "summarize":
        defs.push({
          kind: "file_workbench_summarize",
          name: names.summarize ?? "summarize",
          completionModelId: completionModelId ?? "",
          skipSessionCheck,
          descriptionOverride,
        });
        break;
      case "tabular":
        // CSV/XLSX path is three tools: schema/sample inspection, SQL query,
        // and invariant verification (the self-check oracle over the same sandbox).
        defs.push(
          {
            kind: "file_workbench_inspect_table",
            name: "inspect_table",
            skipSessionCheck,
            ...(resultUi ? { resultUi: true } : {}),
            descriptionOverride,
          },
          {
            kind: "file_workbench_query_table",
            name: "query_table",
            skipSessionCheck,
            ...(resultUi ? { resultUi: true } : {}),
            descriptionOverride,
          },
          {
            kind: "file_workbench_assert_table",
            name: "assert_table",
            skipSessionCheck,
            ...(resultUi ? { resultUi: true } : {}),
            descriptionOverride,
          },
        );
        break;
      case "transcribe":
        defs.push({
          kind: "audio_transcribe",
          name: names.transcribe ?? "transcribe",
          skipSessionCheck,
          descriptionOverride,
        });
        break;
      case "getTranscript":
        defs.push({
          kind: "audio_get_transcript",
          name: names.getTranscript ?? "get_transcript",
          skipSessionCheck,
          descriptionOverride,
        });
        break;
      case "transcriptionStatus":
        defs.push({
          kind: "audio_transcription_status",
          name: names.transcriptionStatus ?? "transcription_status",
          skipSessionCheck,
          descriptionOverride,
        });
        break;
      case "audioMetadata":
        defs.push({
          kind: "audio_metadata",
          name: names.audioMetadata ?? "audio_metadata",
          skipSessionCheck,
          descriptionOverride,
        });
        break;
    }
  }
  return defs;
}
