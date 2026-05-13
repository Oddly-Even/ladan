import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, decodeSession } from "@/lib/auth/session";

/**
 * Lightweight edge gate. Deliberately keeps its import graph minimal:
 *   - `@/lib/auth/session` is in-memory AES decrypt + Zod — no DB, no I/O.
 *
 * Notably, **MCP bearer verification has moved** to
 * `src/app/mcp/[slug]/route.ts`. Putting `resolveMcpServerByBearer` here
 * forced `proxy.ts` to import `@/lib/db/client` (postgres + drizzle),
 * which made every edit anywhere downstream invalidate proxy.ts and broke
 * HMR with `adapterFn is not a function` errors after a few hot reloads.
 *
 * Three responsibilities now:
 *   1. `/mcp/:slug` — pass through. The route handler authenticates.
 *   2. Operator API — require either an admin-bearer header OR a valid
 *      session cookie. Cheap presence checks; no DB lookups.
 *   3. Operator UI — redirect to `/login` if no valid session cookie.
 *
 * `proxy` is exported as `const` (not `function`) because Next.js 16's HMR
 * binds const exports more reliably across recompiles in the proxy file
 * specifically; function-declaration exports sometimes resolved to the
 * Module namespace object during a transient HMR state.
 */
const BEARER_PREFIX = "Bearer ";

const PUBLIC_UI_PATHS = ["/login"];
const PUBLIC_API_PREFIXES = [
  "/api/auth/login",
  "/api/auth/logout",
  "/api/healthz",
  "/api/readyz",
  "/api/openapi.json",
];

function isPublicPath(pathname: string): boolean {
  if (PUBLIC_UI_PATHS.includes(pathname)) return true;
  if (pathname === "/api-docs") return true;
  for (const prefix of PUBLIC_API_PREFIXES) {
    if (pathname === prefix || pathname.startsWith(prefix + "/")) return true;
  }
  return false;
}

export const proxy = async (request: NextRequest) => {
  const { pathname } = request.nextUrl;

  // /mcp/:slug — pass through. Route handler does its own bearer auth.
  if (pathname.startsWith("/mcp/")) {
    return NextResponse.next();
  }

  // Operator API — bearer (CLI/curl) OR session cookie (UI).
  if (pathname.startsWith("/api/") && !isPublicPath(pathname)) {
    const bearer = request.headers.get("authorization") ?? "";
    const cookie = request.cookies.get(SESSION_COOKIE)?.value;
    const hasBearer = bearer.startsWith(BEARER_PREFIX);
    const hasValidSession = cookie ? decodeSession(cookie) !== null : false;
    if (!hasBearer && !hasValidSession) {
      return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    }
    return NextResponse.next();
  }

  // Operator UI pages.
  if (isPublicPath(pathname)) return NextResponse.next();

  const sessionCookie = request.cookies.get(SESSION_COOKIE)?.value;
  if (!sessionCookie || !decodeSession(sessionCookie)) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("next", pathname);
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
};

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)"],
};
