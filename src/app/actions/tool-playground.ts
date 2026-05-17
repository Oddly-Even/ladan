"use server";

/**
 * Operator-facing tool playground actions. Session-gated (no bearer); the
 * playground exists so operators can verify retrieval end-to-end from the
 * UI without spinning up MCP Inspector or wiring a real chat client.
 *
 * Dispatch runs through `runToolViaMcp` — an in-memory MCP transport pair
 * that exercises the real tool builders + ctx wiring, so every tool kind
 * works identically here and over the wire.
 *
 * `presignFileForPlaygroundAction` mimics the prod ingestion flow locally:
 * the host (eneo) uploads to its own storage and mints a signed URL, then
 * passes that URL to the MCP `ingest_url` tool. The playground does the
 * same — uploads to a transient bucket prefix, signs, returns the URL —
 * so an operator can pick a file and exercise the exact same code path
 * the LLM-driven flow uses in production.
 */
import { requireSession } from "@/lib/auth/session";
import { runToolViaMcp, type PlaygroundResult } from "@/lib/mcp/tools/run-tool-via-mcp";
import { uploadAndPresignForPlayground } from "@/lib/files/playground-presigned";

export async function runToolOnServerAction(input: {
  serverSlug: string;
  toolName: string;
  args: Record<string, unknown>;
  /** Optional override; defaults to a random per-call UUID on the server. */
  sessionId?: string;
}): Promise<PlaygroundResult> {
  await requireSession();
  return runToolViaMcp(input);
}

export type PresignedUploadResult = {
  url: string;
  expiresAt: string;
};

/**
 * Upload the file to the transient playground prefix in object storage
 * and return a presigned GET URL. The dialog hands that URL to the MCP
 * `ingest_url` tool so the full prod flow (signed URL → server fetch →
 * index) runs end-to-end against the operator's pick.
 */
export async function presignFileForPlaygroundAction(
  formData: FormData,
): Promise<PresignedUploadResult> {
  await requireSession();
  const file = formData.get("file");
  if (!(file instanceof File)) {
    throw new Error("file form field missing or not a File");
  }
  if (file.size === 0) {
    throw new Error("file is empty");
  }
  const result = await uploadAndPresignForPlayground(file);
  return { url: result.url, expiresAt: result.expiresAt };
}
