import { NextResponse, type NextRequest } from "next/server";
import { resolveCollectionByBearer } from "@/lib/providers/collections";

/**
 * Bearer-auth gate for `/mcp/:slug` routes. Resolves the collection from the
 * URL slug + bearer token, then forwards `x-collection-id` and
 * `x-embedding-model-id` to the route handler so the MCP handler doesn't
 * have to re-authenticate.
 *
 * Next.js 16 renamed `middleware.ts` → `proxy.ts`; the proxy runtime is
 * `nodejs` (not configurable), which is exactly what we need for
 * `@node-rs/argon2` to load.
 */
const BEARER_PREFIX = "Bearer ";

export async function proxy(request: NextRequest) {
  const match = /^\/mcp\/([^/?#]+)/.exec(request.nextUrl.pathname);
  if (!match) return NextResponse.next();
  const slug = match[1];
  if (!slug) return NextResponse.next();

  const header = request.headers.get("authorization") ?? "";
  if (!header.startsWith(BEARER_PREFIX)) {
    return NextResponse.json({ error: "missing bearer" }, { status: 401 });
  }
  const token = header.slice(BEARER_PREFIX.length).trim();

  const resolved = await resolveCollectionByBearer(slug, token);
  if (!resolved) {
    return NextResponse.json({ error: "invalid bearer" }, { status: 401 });
  }

  const forwarded = new Headers(request.headers);
  forwarded.set("x-collection-id", resolved.id);
  forwarded.set("x-embedding-model-id", resolved.embeddingModelId);
  return NextResponse.next({ request: { headers: forwarded } });
}

export const config = {
  matcher: "/mcp/:path*",
};
