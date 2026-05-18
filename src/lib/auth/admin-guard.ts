/**
 * Constant-time admin-secret gate for operator REST routes.
 *
 * Every route under `/api/{provider-credentials,embedding-models,collections,...}`
 * calls `requireAdmin(request)` first. The MCP route under `/mcp/:slug` uses
 * the per-collection bearer in `src/middleware.ts` instead — these are
 * orthogonal credentials.
 */
import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { loadConfig } from "@/lib/config";
import { getSession } from "./session";

const BEARER_PREFIX = "Bearer ";

export function requireAdmin(request: Request): NextResponse | null {
  const header = request.headers.get("authorization") ?? "";
  if (!header.startsWith(BEARER_PREFIX)) {
    return NextResponse.json({ error: "missing bearer" }, { status: 401 });
  }
  const presented = header.slice(BEARER_PREFIX.length).trim();
  if (!matchesAdminBearer(presented)) {
    return NextResponse.json({ error: "invalid bearer" }, { status: 401 });
  }
  return null;
}

/**
 * Constant-time comparison of a presented bearer against `ADMIN_SECRET`.
 * Exposed separately so routes that accept multiple auth shapes (e.g.
 * `/api/files`, which accepts ADMIN_SECRET OR a per-MCP-server bearer) can
 * test for admin without short-circuiting the response.
 */
export function matchesAdminBearer(presented: string): boolean {
  const expected = loadConfig().ADMIN_SECRET;
  const a = Buffer.from(presented, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Accept either an operator session cookie (in-app browser) OR the admin
 * bearer (service-to-service). Use on routes that have both audiences —
 * e.g. the file-download endpoint, which a logged-in operator opens in a
 * new tab AND `search_knowledge` may surface as a citation link consumed
 * by a chat backend authenticated via bearer.
 *
 * Unlike `requireSession`, this never redirects — it returns a 401 JSON
 * response if neither credential is valid, so browser fetches and the
 * eventual `<a href>` open both behave predictably.
 */
export async function requireSessionOrAdmin(request: Request): Promise<NextResponse | null> {
  const session = await getSession();
  if (session) return null;
  return requireAdmin(request);
}
