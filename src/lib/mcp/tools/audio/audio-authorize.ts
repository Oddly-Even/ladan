/**
 * Audio guard for qa/summarize. An ingested audio file has no chunks until the
 * transcribe tool has run (transcription is lazy + billed — see
 * `process-audio-transcription.ts`), so retrieval over it would silently
 * return nothing. This guard rejects untranscribed audio file_ids with an
 * instructive pointer to the transcribe tool instead.
 */
import { and, eq, gt, inArray, isNull, like, or } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { uploadedFile } from "@/lib/db/schema";
import { FileWorkbenchAuthError } from "../session-files/authorize";
import type { FileRef } from "../session-files/file-ref";

export async function assertNoUntranscribedAudio(
  refs: FileRef[],
  mcpServerId: string,
  workspaceId: string | undefined,
): Promise<void> {
  if (refs.length === 0) return;
  const now = new Date();
  const scopeFilter = workspaceId
    ? or(
        and(eq(uploadedFile.workspaceId, workspaceId), gt(uploadedFile.expiresAt, now)),
        isNull(uploadedFile.workspaceId),
      )
    : isNull(uploadedFile.workspaceId);
  const rows = await db
    .select({ id: uploadedFile.id, name: uploadedFile.name })
    .from(uploadedFile)
    .where(
      and(
        inArray(
          uploadedFile.id,
          refs.map((r) => r.uuid),
        ),
        eq(uploadedFile.mcpServerId, mcpServerId),
        like(uploadedFile.mimeType, "audio/%"),
        isNull(uploadedFile.transcriptSegments),
        scopeFilter,
      ),
    );
  if (rows.length > 0) {
    const names = rows.map((r) => `'${r.name}'`).join(", ");
    throw new FileWorkbenchAuthError(
      `audio file(s) ${names} are not transcribed yet — call transcribe first (it starts the transcription), poll list_files until status is "ready", then retry`,
    );
  }
}
