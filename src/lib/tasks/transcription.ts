/**
 * Transcription task adapter: computes task status from the authoritative
 * `uploaded_file` row. Also home of the canonical four-phase mapping the
 * audio tools (`audio_transcription_status`, `audio_get_transcript`) branch
 * on — one function, so the wire tools and the task read-model can never
 * disagree about what state a transcription is in.
 *
 * Phase → task state: `transcribing` (and pre-transcribe ingest) → working;
 * `ready` → completed; `failed` → failed; `not_started` → working with a
 * "not started" detail (a task for the subject only exists once `transcribe`
 * claimed it, so an adapter read in that phase means the claim landed but
 * the worker hasn't flipped the row yet).
 */
import { loadUploadedFile } from "@/lib/files/uploaded-files";
import { registerTaskKind, type TaskStatus } from "./store";

export const AUDIO_TRANSCRIPTION_TASK_KIND = "audio_transcription";

/** The subset of `uploaded_file` the phase mapping needs. */
export type TranscriptionPhaseFile = {
  status: "queued" | "processing" | "ready" | "failed";
  transcriptSegments: unknown | null;
};

export type TranscriptionPhase = "not_started" | "transcribing" | "ready" | "failed";

/**
 * The canonical transcription state machine. `ready` on the file row means
 * "ingest finished"; the transcript exists only when `transcriptSegments`
 * is set (transcription is lazy and billed — see
 * `src/lib/files/process-audio-transcription.ts`).
 */
export function transcriptionPhase(file: TranscriptionPhaseFile): TranscriptionPhase {
  if (file.status === "failed") return "failed";
  if (file.status !== "ready") return "transcribing";
  return file.transcriptSegments == null ? "not_started" : "ready";
}

async function transcriptionTaskStatus(subjectRef: string): Promise<TaskStatus> {
  const file = await loadUploadedFile(subjectRef);
  if (!file) {
    // The subject row expired or was deleted — the operation can no longer
    // complete, and its output is gone.
    return { state: "failed", error: "audio file no longer exists (expired or deleted)" };
  }
  switch (transcriptionPhase(file)) {
    case "ready":
      return { state: "completed" };
    case "failed":
      return { state: "failed", error: file.error ?? "unknown error" };
    case "transcribing":
      return { state: "working", detail: "transcribing" };
    case "not_started":
      return { state: "working", detail: "claimed, not started" };
  }
}

registerTaskKind({ kind: AUDIO_TRANSCRIPTION_TASK_KIND, status: transcriptionTaskStatus });
