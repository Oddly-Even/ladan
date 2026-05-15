/**
 * Stream the original uploaded bytes from S3-compatible storage.
 *
 * Used by:
 *   - The `source_url` returned in `search_knowledge` hits, so LLMs (and
 *     UIs that surface citations) can link to the source document.
 *   - The operator UI's "Open file" affordance on the Collection detail
 *     page.
 *
 * v1 always proxies the bytes through this route. Presigned S3 URLs are a
 * v2 optimization — operators benefit when the bucket is fronted by a CDN.
 */
import { NextResponse } from "next/server";
import { requireSessionOrAdmin } from "@/lib/auth/admin-guard";
import { s3Storage } from "@/lib/files/storage";
import { loadUploadedFileScopedTo } from "@/lib/files/uploaded-files";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

type Params = Promise<{ slug: string; fileId: string }>;

export async function GET(request: Request, ctx: { params: Params }) {
  const denied = await requireSessionOrAdmin(request);
  if (denied) return denied;
  const { slug, fileId } = await ctx.params;

  const scoped = await loadUploadedFileScopedTo(slug, fileId);
  if (!scoped || !scoped.inCollection) {
    return NextResponse.json({ error: "file not found in this collection" }, { status: 404 });
  }
  const f = scoped.file;

  let stream;
  try {
    stream = await s3Storage().get(f.storageKey);
  } catch (err) {
    logger.warn({ err, storageKey: f.storageKey }, "s3 get failed; storage object missing");
    return NextResponse.json(
      {
        error: "file storage object missing",
        detail: err instanceof Error ? err.message : String(err),
      },
      { status: 404 },
    );
  }

  // Node Readable → Web ReadableStream → Response body. Next.js accepts the
  // Web stream directly for streaming responses.
  const webStream = new ReadableStream({
    start(controller) {
      stream.on("data", (chunk: Buffer | string) => {
        controller.enqueue(typeof chunk === "string" ? Buffer.from(chunk) : new Uint8Array(chunk));
      });
      stream.on("end", () => controller.close());
      stream.on("error", (err) => controller.error(err));
    },
  });

  // Use inline disposition with a quoted filename — browsers show inline
  // for PDFs/images; CLIs/curl can `-O` to save.
  const safeName = f.name.replace(/[^\w.\- ]/g, "_");

  return new Response(webStream, {
    status: 200,
    headers: {
      "Content-Type": f.mimeType,
      "Content-Length": String(f.sizeBytes),
      "Content-Disposition": `inline; filename="${safeName}"`,
      "Cache-Control": "private, max-age=60",
    },
  });
}
