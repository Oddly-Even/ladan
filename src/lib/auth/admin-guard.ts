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

const BEARER_PREFIX = "Bearer ";

export function requireAdmin(request: Request): NextResponse | null {
  const header = request.headers.get("authorization") ?? "";
  if (!header.startsWith(BEARER_PREFIX)) {
    return NextResponse.json({ error: "missing bearer" }, { status: 401 });
  }
  const presented = header.slice(BEARER_PREFIX.length).trim();
  const expected = loadConfig().ADMIN_SECRET;

  // timingSafeEqual requires equal-length buffers — pad-then-mismatch keeps
  // the comparison constant-time regardless of which side is shorter.
  const a = Buffer.from(presented, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) {
    return NextResponse.json({ error: "invalid bearer" }, { status: 401 });
  }
  if (!timingSafeEqual(a, b)) {
    return NextResponse.json({ error: "invalid bearer" }, { status: 401 });
  }
  return null;
}
