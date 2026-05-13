/**
 * Operator login. Phase 1 validates `secret` against the `ADMIN_SECRET`
 * env var via constant-time compare; on match, sets the encrypted session
 * cookie. Phase 2 OIDC will replace this handler entirely (the cookie
 * format stays the same so server-component callers don't change).
 */
import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { loadConfig } from "@/lib/config";
import { SESSION_COOKIE, makeSession } from "@/lib/auth/session";

const BodySchema = z.object({ secret: z.string().min(1) });

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const parsed = BodySchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json({ error: "missing secret" }, { status: 400 });
  }
  const expected = loadConfig().ADMIN_SECRET;
  const a = Buffer.from(parsed.data.secret, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return NextResponse.json({ error: "invalid secret" }, { status: 401 });
  }

  const session = makeSession("operator", "admin-secret");
  const res = NextResponse.json({ ok: true, expiresAt: session.data.expiresAt });
  res.cookies.set({
    name: SESSION_COOKIE,
    value: session.value,
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: session.maxAgeSeconds,
  });
  return res;
}
