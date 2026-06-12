/** DCAT-AP Feeds pages 1..N — the flat chronological chain after page 0. */
import { serveFeedPage } from "@/lib/dcat/feed/serve";

export const dynamic = "force-dynamic";

type Params = Promise<{ slug: string; n: string }>;

export async function GET(request: Request, routeCtx: { params: Params }) {
  const { slug, n } = await routeCtx.params;
  const page = Number.parseInt(n, 10);
  if (!Number.isInteger(page) || page < 1) {
    return Response.json({ error: "not_found" }, { status: 404 });
  }
  return serveFeedPage(slug, request, page);
}
