/**
 * `/api/collections/[slug]/files` — list + upload endpoints.
 *
 * Auth: admin bearer (operator-issued tokens / chat backend service-to-service).
 * In-app uploads go through the `uploadFileAction` server action which uses
 * session auth; both paths share `performUpload` from `@/lib/files/upload`.
 */
import { NextResponse } from "next/server";
import { requireCanApi } from "@/lib/auth/authz";
import { listUploadedFilesForCollection } from "@/lib/files/uploaded-files";
import { performUpload, UploadError } from "@/lib/files/upload";

export const dynamic = "force-dynamic";

type Params = Promise<{ slug: string }>;

function numericParam(raw: string | null): number | undefined {
  if (raw === null) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

export async function GET(request: Request, ctx: { params: Params }) {
  const { denied } = await requireCanApi("read", "Collection");
  if (denied) return denied;
  const { slug } = await ctx.params;

  // Optional pagination. `listUploadedFilesForCollection` clamps limit to
  // [1, 500]; bad/absent values fall back to its defaults.
  const url = new URL(request.url);
  const limit = numericParam(url.searchParams.get("limit"));
  const offset = numericParam(url.searchParams.get("offset"));
  const files = await listUploadedFilesForCollection(slug, { limit, offset });
  return NextResponse.json(
    files.map((f) => ({
      id: f.id,
      name: f.name,
      mimeType: f.mimeType,
      sizeBytes: f.sizeBytes,
      status: f.status,
      error: f.error,
      pageCount: f.pageCount,
      createdAt: f.createdAt,
      processedAt: f.processedAt,
    })),
  );
}

export async function POST(request: Request, ctx: { params: Params }) {
  const { denied } = await requireCanApi("update", "Collection");
  if (denied) return denied;
  const { slug } = await ctx.params;

  let form: FormData;
  try {
    form = await request.formData();
  } catch (err) {
    return NextResponse.json(
      {
        error: "invalid multipart/form-data",
        detail: err instanceof Error ? err.message : String(err),
      },
      { status: 400 },
    );
  }

  const fileField = form.get("file");
  if (!(fileField instanceof File)) {
    return NextResponse.json(
      { error: "missing `file` form field (multipart/form-data)" },
      { status: 400 },
    );
  }

  try {
    const result = await performUpload(slug, fileField);
    return NextResponse.json(result, { status: 202 });
  } catch (err) {
    if (err instanceof UploadError) {
      return NextResponse.json(
        { error: err.message, ...(err.extra ?? {}) },
        { status: err.status },
      );
    }
    throw err;
  }
}
