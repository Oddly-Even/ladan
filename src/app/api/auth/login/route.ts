/**
 * Operator login — username + password against the `user` table.
 * `verifyLocalLogin` is constant-time-ish (runs the same number of argon2
 * verifies whether or not the row exists), so an attacker can't enumerate
 * usernames by timing. On success we mirror the user's
 * `mustChangeCredentials` flag into the session cookie; the proxy
 * middleware uses it to gate everything except `/login/change-credentials`
 * until the bootstrap user picks real credentials.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { ensureBootstrapUser, touchLastLogin, verifyLocalLogin } from "@/lib/auth/users";
import { SESSION_COOKIE, makeSession } from "@/lib/auth/session";
import { logger } from "@/lib/logger";

const BodySchema = z.object({
  username: z.string().min(1).max(120),
  password: z.string().min(1),
});

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const parsed = BodySchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json({ error: "missing_fields" }, { status: 400 });
  }

  // Self-heal: if someone deleted every user row the deployment would be
  // unusable. Re-seed the bootstrap admin so the first login still works.
  await ensureBootstrapUser().catch((err) => {
    logger.warn({ err }, "ensureBootstrapUser failed during login");
  });

  const user = await verifyLocalLogin(parsed.data);
  if (!user) {
    return NextResponse.json({ error: "invalid_credentials" }, { status: 401 });
  }

  void touchLastLogin(user.id);

  const session = makeSession({
    userId: user.id,
    issuer: "local",
    mustChangeCredentials: user.mustChangeCredentials,
  });
  const res = NextResponse.json({
    ok: true,
    expiresAt: session.data.expiresAt,
    mustChangeCredentials: user.mustChangeCredentials,
  });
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
