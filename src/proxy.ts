import { NextResponse, type NextRequest } from "next/server";
import createMiddleware from "next-intl/middleware";
import { SESSION_COOKIE, cookieSecure, decodeSession } from "@/lib/auth/session";
import { isBearerBypassPath } from "@/lib/api/bearer-bypass-paths";
import { routing } from "@/i18n/routing";

/**
 * Lightweight edge gate. Deliberately keeps its import graph minimal:
 *   - `@/lib/auth/session` is in-memory AES decrypt + Zod — no DB, no I/O.
 *   - `@/i18n/routing` is config-only (no React, no I/O, edge-safe).
 *
 * Notably, **MCP bearer verification has moved** to
 * `src/app/mcp/[slug]/route.ts`. Putting `resolveMcpServerByBearer` here
 * forced `proxy.ts` to import `@/lib/db/client` (postgres + drizzle),
 * which made every edit anywhere downstream invalidate proxy.ts and broke
 * HMR with `adapterFn is not a function` errors after a few hot reloads.
 *
 * Four responsibilities now:
 *   1. `/mcp/:slug` — pass through. The route handler authenticates.
 *   2. Operator API — require a valid session cookie. Cheap presence
 *      check; no DB lookups. Sessions with `mustChangeCredentials=true`
 *      may only call `/api/auth/change-credentials` and the public auth
 *      endpoints; everything else gets a 403.
 *   3. `/api-docs` — public Scalar UI; pass through (no locale).
 *   4. Operator UI — run the next-intl middleware first (so unprefixed
 *      URLs redirect to `/sv/...`), then redirect to the locale-prefixed
 *      `/{locale}/login` if no valid session cookie. Sessions with
 *      `mustChangeCredentials=true` are funneled to
 *      `/{locale}/login/change-credentials`.
 *
 * `proxy` is exported as `const` (not `function`) because Next.js 16's HMR
 * binds const exports more reliably across recompiles in the proxy file
 * specifically; function-declaration exports sometimes resolved to the
 * Module namespace object during a transient HMR state.
 */
const PUBLIC_UI_PATHS = ["/login", "/login/change-credentials"];
const CHANGE_CREDENTIALS_UI_PATH = "/login/change-credentials";
const PUBLIC_API_PREFIXES = [
  "/api/auth/login",
  "/api/auth/logout",
  "/api/auth/oidc/start",
  "/api/auth/oidc/callback",
  "/api/healthz",
  "/api/readyz",
  "/api/openapi.json",
  "/api/uploads",
  // Document image assets — signature-gated in the route handler (HMAC over
  // the asset id), not session-gated: MCP hosts GET these to render answer
  // markdown without an operator cookie.
  "/api/assets",
  // Public completion-endpoint chat (session-token + CORS auth in the route,
  // not the operator cookie) — browsers call it cross-origin, so it must skip
  // the operator-session gate here like /mcp/ does.
  "/api/public-chat",
  // Instance branding logo — resident-facing chat surfaces render it without an
  // operator cookie, so the GET is public (no secrets, a single shared image).
  "/api/branding",
  // Embedded authorization server (ID-JAG, docs/oauth.md §9): external
  // requesting apps POST the jwt-bearer exchange with neither cookie nor
  // bearer header, and the JWKS is public by definition. The token route
  // does its own validation + rate limiting.
  "/api/oauth/token",
  "/api/oauth/jwks",
];
const CHANGE_CREDENTIALS_API_PATHS = ["/api/auth/change-credentials"];

/**
 * Matches a leading locale segment so the auth gate can compare against the
 * locale-stripped path. Built once at module load from the routing config.
 *   "/sv/login" → "/login"
 *   "/en"       → "/"
 *   "/foo"      → "/foo"  (no prefix, untouched)
 */
const LOCALE_PREFIX_RE = new RegExp(`^/(?:${routing.locales.join("|")})(?=/|$)`);

function stripLocalePrefix(pathname: string): string {
  const stripped = pathname.replace(LOCALE_PREFIX_RE, "");
  return stripped === "" ? "/" : stripped;
}

function isPublicApiPath(pathname: string): boolean {
  for (const prefix of PUBLIC_API_PREFIXES) {
    if (pathname === prefix || pathname.startsWith(prefix + "/")) return true;
  }
  return false;
}

// Expire the session cookie on a response. Used when a cookie is present
// but doesn't decode — typically because APP_ENCRYPTION_KEY rotated, the
// cookie expired, or the JSON shape changed across versions. Clearing here
// stops the browser from re-sending the stale value on every navigation.
function clearSessionCookie(response: NextResponse): void {
  response.cookies.set({
    name: SESSION_COOKIE,
    value: "",
    httpOnly: true,
    sameSite: "lax",
    secure: cookieSecure(),
    path: "/",
    maxAge: 0,
  });
}

const intlMiddleware = createMiddleware(routing);

export const proxy = async (request: NextRequest) => {
  const { pathname } = request.nextUrl;

  // /mcp/:slug — pass through. Route handler does its own bearer auth.
  if (pathname.startsWith("/mcp/")) {
    return NextResponse.next();
  }

  // /dcat/:slug — pass through. Same model as /mcp: the DCAT routes resolve
  // the endpoint's auth mode themselves (dataportal.se harvesting needs
  // `none`-auth endpoints to be reachable without credentials).
  if (pathname.startsWith("/dcat/")) {
    return NextResponse.next();
  }

  // RFC 9728 protected-resource metadata + any future `.well-known/` docs
  // (machine-readable, public). Pass through verbatim — the rewrite in
  // next.config.mjs sends `/.well-known/oauth-protected-resource(/...)`
  // to the handler under `/api/oauth-protected-resource/...`. Bypassing
  // here keeps the i18n middleware from prefixing the URL with `/sv` and
  // breaking discovery for non-browser callers (external MCP brokers).
  if (pathname.startsWith("/.well-known/")) {
    return NextResponse.next();
  }

  // Operator API — session cookie only. No locale prefix.
  if (pathname.startsWith("/api/")) {
    if (isPublicApiPath(pathname)) return NextResponse.next();
    // Provisioning- and push-bearer endpoints authenticate in the handler (no
    // operator cookie). Only bypass the session gate when a Bearer token is
    // actually present, so cookie-mode operator UI paths (e.g. dual-mode
    // `POST /api/collections` from the browser) stay session-gated.
    if (
      isBearerBypassPath(pathname) &&
      (request.headers.get("authorization") ?? "").startsWith("Bearer ")
    ) {
      return NextResponse.next();
    }
    const cookie = request.cookies.get(SESSION_COOKIE)?.value;
    const session = cookie ? decodeSession(cookie) : null;
    if (!session) {
      const denied = NextResponse.json({ error: "unauthorized" }, { status: 401 });
      if (cookie) clearSessionCookie(denied);
      return denied;
    }
    if (session.mustChangeCredentials && !CHANGE_CREDENTIALS_API_PATHS.includes(pathname)) {
      return NextResponse.json(
        {
          error: "must_change_credentials",
          message: "complete /login/change-credentials before using this endpoint",
        },
        { status: 403 },
      );
    }
    return NextResponse.next();
  }

  // Scalar API docs — public, no locale.
  if (pathname === "/api-docs") return NextResponse.next();

  // Everything else is UI: run next-intl first so `/` and `/foo` get
  // rewritten / redirected to `/{locale}/...`.
  const intlResponse = intlMiddleware(request);

  // next-intl returned a redirect (e.g. `/` → `/sv`, or unsupported locale →
  // notFound shape) — honor it before we even think about auth.
  if (intlResponse.status >= 300 && intlResponse.status < 400) {
    return intlResponse;
  }

  // Auth-gate the locale-stripped pathname so `/sv/login` and `/en/login`
  // both register as the public `/login`.
  const stripped = stripLocalePrefix(pathname);
  if (PUBLIC_UI_PATHS.includes(stripped)) return intlResponse;

  const sessionCookie = request.cookies.get(SESSION_COOKIE)?.value;
  const session = sessionCookie ? decodeSession(sessionCookie) : null;
  if (!session) {
    const match = LOCALE_PREFIX_RE.exec(pathname);
    const locale = match ? pathname.slice(1, match[0].length) : routing.defaultLocale;
    const url = request.nextUrl.clone();
    const nextPath = `${pathname}${request.nextUrl.search}`;
    url.pathname = `/${locale}/login`;
    url.search = "";
    url.searchParams.set("next", nextPath);
    const bounce = NextResponse.redirect(url);
    if (sessionCookie) clearSessionCookie(bounce);
    return bounce;
  }
  if (session.mustChangeCredentials && stripped !== CHANGE_CREDENTIALS_UI_PATH) {
    const match = LOCALE_PREFIX_RE.exec(pathname);
    const locale = match ? pathname.slice(1, match[0].length) : routing.defaultLocale;
    const url = request.nextUrl.clone();
    url.pathname = `/${locale}${CHANGE_CREDENTIALS_UI_PATH}`;
    url.search = "";
    return NextResponse.redirect(url);
  }
  return intlResponse;
};

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)"],
};
