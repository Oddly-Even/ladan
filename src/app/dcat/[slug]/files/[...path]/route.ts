/**
 * Distribution download: streams one file from the endpoint's files surface.
 * This URL is what every dcat:Distribution's accessURL/downloadURL points at.
 */
import { resolveDcatRequest } from "@/lib/dcat/http";

export const dynamic = "force-dynamic";

type Params = Promise<{ slug: string; path: string[] }>;

export async function GET(request: Request, routeCtx: { params: Params }) {
  const { slug, path } = await routeCtx.params;
  const resolution = await resolveDcatRequest(slug, request);
  if (!resolution.ok) return resolution.response;
  const { filesProvider, params } = resolution.dcat;

  const decoded = path.map((segment) => {
    try {
      return decodeURIComponent(segment);
    } catch {
      return segment;
    }
  });
  const content = await filesProvider.open(params, decoded);
  if (!content) return Response.json({ error: "not_found" }, { status: 404 });

  const safeName = (decoded[decoded.length - 1] ?? "file").replace(/[^\w.\- ]/g, "_");
  const headers: Record<string, string> = {
    "Content-Type": content.mediaType,
    "Content-Disposition": `inline; filename="${safeName}"`,
    "Cache-Control": "private, max-age=60",
    ...(content.sizeBytes !== undefined ? { "Content-Length": String(content.sizeBytes) } : {}),
    ...(content.etag ? { ETag: content.etag } : {}),
  };
  return new Response(content.body as BodyInit, { status: 200, headers });
}
