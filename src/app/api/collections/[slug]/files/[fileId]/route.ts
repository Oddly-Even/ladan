/**
 * Per-file metadata + delete endpoints.
 *
 * GET   /api/collections/[slug]/files/[fileId] — status + metadata.
 * DELETE same path — cascade-deletes chunks + embeddings via FK, then
 *                    deletes the S3 object.
 */
import { NextResponse } from "next/server";
import { requireCanApi } from "@/lib/auth/authz";
import { deleteUploadedFile, loadUploadedFileScopedTo } from "@/lib/files/uploaded-files";

export const dynamic = "force-dynamic";

type Params = Promise<{ slug: string; fileId: string }>;

export async function GET(request: Request, ctx: { params: Params }) {
  const { denied } = await requireCanApi("read", "Collection");
  if (denied) return denied;
  const { slug, fileId } = await ctx.params;

  const scoped = await loadUploadedFileScopedTo(slug, fileId);
  if (!scoped) return NextResponse.json({ error: "file not found" }, { status: 404 });
  if (!scoped.inCollection) {
    // Hide cross-Collection IDs behind a 404 (don't leak existence).
    return NextResponse.json({ error: "file not found in this collection" }, { status: 404 });
  }
  const f = scoped.file;
  return NextResponse.json({
    id: f.id,
    name: f.name,
    mimeType: f.mimeType,
    sizeBytes: f.sizeBytes,
    status: f.status,
    error: f.error,
    pageCount: f.pageCount,
    createdAt: f.createdAt,
    processedAt: f.processedAt,
  });
}

export async function DELETE(request: Request, ctx: { params: Params }) {
  const { denied } = await requireCanApi("update", "Collection");
  if (denied) return denied;
  const { slug, fileId } = await ctx.params;

  const scoped = await loadUploadedFileScopedTo(slug, fileId);
  if (!scoped || !scoped.inCollection) {
    return NextResponse.json({ error: "file not found in this collection" }, { status: 404 });
  }

  const result = await deleteUploadedFile(fileId);
  return NextResponse.json(result);
}
