/**
 * DCAT-AP Feeds page 0 (the tree:view entry point) for one endpoint. Draft
 * SEMIC standard — see `src/lib/dcat/feed/publish.ts` for the model and the
 * `x-spec-status` header rationale.
 */
import { serveFeedPage } from "@/lib/dcat/feed/serve";

export const dynamic = "force-dynamic";

type Params = Promise<{ slug: string }>;

export async function GET(request: Request, routeCtx: { params: Params }) {
  const { slug } = await routeCtx.params;
  return serveFeedPage(slug, request, 0);
}
