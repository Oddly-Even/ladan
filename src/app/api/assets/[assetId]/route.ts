/**
 * Serve an image asset extracted from an uploaded document (`file_asset`).
 *
 * These URLs are baked into `uploaded_file.extracted_markdown` and copied into
 * `chunk.text`, then returned to MCP hosts that render the answer markdown and
 * GET the image WITHOUT an operator session. Access is therefore gated by an
 * HMAC signature (see `src/lib/files/asset-url.ts`) rather than auth: the
 * signature is unforgeable and the asset id alone isn't enough to fetch.
 *
 * Bytes are proxied from S3 (same pattern as the file-download route). The key
 * is content-addressed, so the response is immutable and aggressively cacheable.
 */
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { fileAsset } from "@/lib/db/schema";
import { assetIdFromPathParam, verifyAssetSig } from "@/lib/files/asset-url";
import { s3Storage } from "@/lib/files/storage";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

type Params = Promise<{ assetId: string }>;

export async function GET(request: Request, ctx: { params: Params }) {
  const { assetId: rawAssetId } = await ctx.params;
  // URLs may be self-describing (`{id}.png`); the extension is not part of the
  // signed payload, so strip it back to the bare id for verify + lookup.
  const assetId = assetIdFromPathParam(rawAssetId);
  const url = new URL(request.url);
  const sig = url.searchParams.get("sig");
  const expRaw = url.searchParams.get("exp");
  const exp = expRaw ? Number(expRaw) : undefined;

  if (!sig || !verifyAssetSig(assetId, sig, exp)) {
    return NextResponse.json({ error: "invalid signature" }, { status: 403 });
  }

  const [asset] = await db
    .select({
      storageKey: fileAsset.storageKey,
      mimeType: fileAsset.mimeType,
      sizeBytes: fileAsset.sizeBytes,
    })
    .from(fileAsset)
    .where(eq(fileAsset.id, assetId))
    .limit(1);
  if (!asset) {
    return NextResponse.json({ error: "asset not found" }, { status: 404 });
  }

  let stream;
  try {
    stream = await s3Storage().get(asset.storageKey);
  } catch (err) {
    logger.warn({ err, storageKey: asset.storageKey }, "s3 get failed; asset object missing");
    return NextResponse.json({ error: "asset storage object missing" }, { status: 404 });
  }

  // Node Readable → Web ReadableStream → Response body.
  const webStream = new ReadableStream({
    start(controller) {
      stream.on("data", (chunk: Buffer | string) => {
        controller.enqueue(typeof chunk === "string" ? Buffer.from(chunk) : new Uint8Array(chunk));
      });
      stream.on("end", () => controller.close());
      stream.on("error", (err) => controller.error(err));
    },
  });

  // Raster images render inline; SVG (which shouldn't be rehosted in the first
  // place) is forced to download so a host can't be tricked into inline script.
  const isSvg = asset.mimeType === "image/svg+xml";

  return new Response(webStream, {
    status: 200,
    headers: {
      "Content-Type": isSvg ? "application/octet-stream" : asset.mimeType,
      "Content-Length": String(asset.sizeBytes),
      "Content-Disposition": isSvg ? "attachment" : "inline",
      // Content-addressed key → bytes never change for this id; cache hard.
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}
