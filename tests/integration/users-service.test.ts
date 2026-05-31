/**
 * Service-layer coverage for `src/lib/auth/users.ts`. Exercises:
 *
 *   - `verifyLocalLogin` happy path, wrong password, unknown username,
 *     disabled account.
 *   - `upsertIdpUser` first-login provision, refresh-on-second-login,
 *     scope-missing → throws.
 *   - `ensureBootstrapUser` idempotency.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import {
  OperatorScopeMissingError,
  countUsers,
  createLocalUser,
  disableUser,
  ensureBootstrapUser,
  upsertIdpUser,
  verifyLocalLogin,
} from "@/lib/auth/users";
import { closeQueueConnections } from "@/lib/queue/queues";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE "user" RESTART IDENTITY CASCADE`);
});

describe("verifyLocalLogin", () => {
  it("returns the user on correct credentials", async () => {
    const user = await createLocalUser({
      username: "alice",
      displayName: "Alice",
      email: "alice@example.com",
      password: "correct horse battery staple",
    });
    const got = await verifyLocalLogin({
      username: "alice",
      password: "correct horse battery staple",
    });
    expect(got?.id).toBe(user.id);
  });

  it("returns null on wrong password", async () => {
    await createLocalUser({
      username: "bob",
      displayName: "Bob",
      password: "right-password-12345",
    });
    expect(
      await verifyLocalLogin({ username: "bob", password: "wrong-password-12345" }),
    ).toBeNull();
  });

  it("returns null on unknown username (and runs an argon2 verify anyway)", async () => {
    const t0 = Date.now();
    const got = await verifyLocalLogin({
      username: "ghost",
      password: "doesnt-matter",
    });
    const elapsed = Date.now() - t0;
    expect(got).toBeNull();
    // Smoke check that we paid the argon2 cost — won't enumerate on timing.
    expect(elapsed).toBeGreaterThan(5);
  });

  it("returns null on a disabled account", async () => {
    const user = await createLocalUser({
      username: "carol",
      displayName: "Carol",
      password: "right-password-12345",
      // Non-admin so the last-active-admin guard doesn't block the disable.
      role: "viewer",
    });
    await disableUser(user.id);
    expect(
      await verifyLocalLogin({ username: "carol", password: "right-password-12345" }),
    ).toBeNull();
  });
});

describe("upsertIdpUser", () => {
  const ISSUER = "https://idp.example.com/realms/ladan";

  it("creates a fresh row on first login when scope is present", async () => {
    const u = await upsertIdpUser({
      sub: "alice-sub",
      issuer: ISSUER,
      email: "alice@example.com",
      name: "Alice Andersson",
      scopes: ["openid", "ladan:admin"],
    });
    expect(u.source).toBe("idp");
    expect(u.username).toBe("alice@example.com");
    expect(u.displayName).toBe("Alice Andersson");
    expect(u.idpSubject).toBe("alice-sub");
    expect(u.idpIssuer).toBe(ISSUER);
  });

  it("refreshes display name + email on subsequent login", async () => {
    const first = await upsertIdpUser({
      sub: "bob-sub",
      issuer: ISSUER,
      email: "bob@example.com",
      name: "Bob",
      scopes: ["ladan:admin"],
    });
    const second = await upsertIdpUser({
      sub: "bob-sub",
      issuer: ISSUER,
      email: "bob.new@example.com",
      name: "Robert",
      scopes: ["ladan:admin"],
    });
    expect(second.id).toBe(first.id);
    expect(second.email).toBe("bob.new@example.com");
    expect(second.displayName).toBe("Robert");
  });

  it("throws OperatorScopeMissingError when ladan:admin is absent", async () => {
    await expect(
      upsertIdpUser({
        sub: "scoped-out",
        issuer: ISSUER,
        email: null,
        name: null,
        scopes: ["openid", "email"],
      }),
    ).rejects.toBeInstanceOf(OperatorScopeMissingError);
  });
});

describe("ensureBootstrapUser", () => {
  it("seeds one admin user when the table is empty", async () => {
    const { created } = await ensureBootstrapUser();
    expect(created).toBe(true);
    expect(await countUsers()).toBe(1);
    // Default credentials work.
    const got = await verifyLocalLogin({ username: "admin", password: "admin" });
    expect(got?.mustChangeCredentials).toBe(true);
  });

  it("is idempotent — does nothing when a user already exists", async () => {
    await createLocalUser({
      username: "preseeded",
      displayName: "Pre",
      password: "preseeded-password-12345",
    });
    const { created } = await ensureBootstrapUser();
    expect(created).toBe(false);
    expect(await countUsers()).toBe(1);
  });
});
