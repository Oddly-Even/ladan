/**
 * Shared handler behind `/dcat/{slug}/feed` and `/dcat/{slug}/feed/page/{n}`.
 * Member source: collection-backed endpoints render from the `dcat_change`
 * log; endpoints with no collection params (e.g. management) synthesize
 * hash-keyed members from their current files.
 */
import { loadFeedChanges, notModified, resolveDcatRequest } from "../http";
import { buildFeedMembers, renderFeedPage, syntheticFeedMembers } from "./publish";

export async function serveFeedPage(
  slug: string,
  request: Request,
  page: number,
): Promise<Response> {
  const resolution = await resolveDcatRequest(slug, request);
  if (!resolution.ok) return resolution.response;
  const { filesProvider, params, collectionIds, ctx } = resolution.dcat;

  const files = await filesProvider.list(params);
  const members =
    collectionIds.length > 0
      ? buildFeedMembers(await loadFeedChanges(collectionIds), files, ctx)
      : syntheticFeedMembers(files, ctx);

  const rendered = renderFeedPage(members, page, ctx);
  if (!rendered) return Response.json({ error: "not_found" }, { status: 404 });

  const headers: Record<string, string> = {
    "Content-Type": "application/trig; charset=utf-8",
    ETag: rendered.etag,
    // Retained members mutate as entities change — pages are never immutable.
    "Cache-Control": "public, max-age=60",
    "x-spec-status": "dcat-ap-feeds-draft",
  };
  if (notModified(request, rendered.etag)) return new Response(null, { status: 304, headers });
  return new Response(rendered.body, { status: 200, headers });
}
