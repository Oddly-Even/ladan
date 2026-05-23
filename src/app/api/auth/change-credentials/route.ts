/**
 * Forced credential-change endpoint for the bootstrap user (and any other
 * row flagged `must_change_credentials=true`). Gated by the session
 * cookie itself: the caller must already be signed in, AND
 * `session.mustChangeCredentials` must be true — otherwise this is a
 * 403, because anyone wanting a normal password change goes through
 * `/users/{id}` or a future self-service flow.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { user } from "@/lib/db/schema";
import { getSession, SESSION_COOKIE, makeSession } from "@/lib/auth/session";
import {
  clearMustChangeCredentials,
  loadUserById,
  renameUser,
  setUserPassword,
} from "@/lib/auth/users";

const MIN_PASSWORD = 12;

const BodySchema = z.object({
  newUsername: z.string().min(1).max(120),
  newPassword: z.string().min(MIN_PASSWORD),
});

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  if (!session.mustChangeCredentials) {
    return NextResponse.json({ error: "not_required" }, { status: 403 });
  }

  const parsed = BodySchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    if (issue?.path?.[0] === "newPassword") {
      return NextResponse.json({ error: "password_too_short" }, { status: 400 });
    }
    return NextResponse.json({ error: "missing_fields" }, { status: 400 });
  }

  const current = await loadUserById(session.userId);
  if (!current) return NextResponse.json({ error: "user_not_found" }, { status: 404 });
  if (current.source !== "local") {
    return NextResponse.json({ error: "not_a_local_user" }, { status: 400 });
  }

  // Don't let the bootstrap user keep the literal "admin" username — that
  // would be operator footgun. We allow any *other* username, even if it
  // collides with another row (we catch the unique-violation below).
  if (
    parsed.data.newUsername.trim().toLowerCase() === "admin" &&
    current.username.toLowerCase() === "admin"
  ) {
    return NextResponse.json({ error: "still_default_username" }, { status: 400 });
  }

  // Reuse the existing service helpers. The rename can collide on the
  // unique index; we surface that as a 409 so the form can show the right
  // toast.
  try {
    await renameUser(current.id, { username: parsed.data.newUsername.trim() });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("user_username_unique") || msg.includes("23505")) {
      return NextResponse.json({ error: "username_taken" }, { status: 409 });
    }
    throw err;
  }

  await setUserPassword(current.id, parsed.data.newPassword, { clearMustChange: true });
  // Defense-in-depth: if the password update raced with another flag-touching
  // write, make sure the flag is cleared.
  await clearMustChangeCredentials(current.id);

  // Mint a fresh session cookie with the cleared flag so the next request
  // doesn't loop back here.
  const session2 = makeSession({
    userId: current.id,
    issuer: session.issuer,
    mustChangeCredentials: false,
  });
  const res = NextResponse.json({ ok: true });
  res.cookies.set({
    name: SESSION_COOKIE,
    value: session2.value,
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: session2.maxAgeSeconds,
  });
  // Touch the row's `lastLoginAt` for the new credentials.
  await db.update(user).set({ lastLoginAt: new Date() }).where(eq(user.id, current.id));
  return res;
}
