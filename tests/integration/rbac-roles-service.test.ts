/**
 * Service-layer coverage for the role bits of `src/lib/auth/users.ts`:
 *
 *   - `roleFromScopes` OIDC scope → role mapping.
 *   - `createLocalUser` role default + explicit role.
 *   - `upsertIdpUser` role provisioning + refresh from scopes.
 *   - `setUserRole` / `disableUser` / `deleteUser` last-admin guard
 *     (`LastAdminError`).
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import {
  LastAdminError,
  OperatorScopeMissingError,
  countActiveAdmins,
  createLocalUser,
  deleteUser,
  disableUser,
  roleFromScopes,
  setUserRole,
  upsertIdpUser,
} from "@/lib/auth/users";
import { closeQueueConnections } from "@/lib/queue/queues";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE "user" RESTART IDENTITY CASCADE`);
});

describe("roleFromScopes", () => {
  it("maps the highest ladan:* scope to a role", () => {
    expect(roleFromScopes(["openid", "ladan:admin"])).toBe("admin");
    expect(roleFromScopes(["ladan:editor"])).toBe("editor");
    expect(roleFromScopes(["ladan:viewer"])).toBe("viewer");
    // admin wins when several are present
    expect(roleFromScopes(["ladan:viewer", "ladan:admin", "ladan:editor"])).toBe("admin");
  });

  it("returns null when no ladan role scope is present", () => {
    expect(roleFromScopes(["openid", "email"])).toBeNull();
    expect(roleFromScopes([])).toBeNull();
  });
});

describe("createLocalUser role", () => {
  it("defaults to admin", async () => {
    const u = await createLocalUser({
      username: "def",
      displayName: "Def",
      password: "correct horse battery staple",
    });
    expect(u.role).toBe("admin");
  });

  it("honors an explicit role", async () => {
    const u = await createLocalUser({
      username: "ed",
      displayName: "Ed",
      password: "correct horse battery staple",
      role: "editor",
    });
    expect(u.role).toBe("editor");
  });
});

describe("upsertIdpUser role", () => {
  const ISSUER = "https://idp.example.com/realms/ladan";

  it("provisions the role from scopes on first login", async () => {
    const u = await upsertIdpUser({
      sub: "v",
      issuer: ISSUER,
      email: "v@example.com",
      name: "Vera",
      scopes: ["openid", "ladan:viewer"],
    });
    expect(u.role).toBe("viewer");
  });

  it("refreshes the role when the IdP scope changes", async () => {
    const first = await upsertIdpUser({
      sub: "p",
      issuer: ISSUER,
      email: "p@example.com",
      name: "Per",
      scopes: ["ladan:viewer"],
    });
    expect(first.role).toBe("viewer");
    const second = await upsertIdpUser({
      sub: "p",
      issuer: ISSUER,
      email: "p@example.com",
      name: "Per",
      scopes: ["ladan:editor"],
    });
    expect(second.id).toBe(first.id);
    expect(second.role).toBe("editor");
  });

  it("refuses to provision when no ladan role scope is present", async () => {
    await expect(
      upsertIdpUser({
        sub: "nope",
        issuer: ISSUER,
        email: null,
        name: null,
        scopes: ["openid"],
      }),
    ).rejects.toBeInstanceOf(OperatorScopeMissingError);
  });
});

describe("last-admin guard", () => {
  async function admin(username: string) {
    return createLocalUser({
      username,
      displayName: username,
      password: "correct horse battery staple",
      role: "admin",
    });
  }

  it("refuses to demote the sole active admin", async () => {
    const a = await admin("solo");
    expect(await countActiveAdmins()).toBe(1);
    await expect(setUserRole(a.id, "editor")).rejects.toBeInstanceOf(LastAdminError);
  });

  it("refuses to disable or delete the sole active admin", async () => {
    const a = await admin("solo2");
    await expect(disableUser(a.id)).rejects.toBeInstanceOf(LastAdminError);
    await expect(deleteUser(a.id)).rejects.toBeInstanceOf(LastAdminError);
  });

  it("allows demoting one admin when another active admin remains", async () => {
    const a = await admin("keep");
    const b = await admin("demote");
    expect(await countActiveAdmins()).toBe(2);
    const updated = await setUserRole(b.id, "viewer");
    expect(updated?.role).toBe("viewer");
    expect(await countActiveAdmins()).toBe(1);
    // ...and now the remaining admin is protected.
    await expect(setUserRole(a.id, "editor")).rejects.toBeInstanceOf(LastAdminError);
  });

  it("ignores a disabled admin when counting (a disabled admin can't be the last one keeping the door open)", async () => {
    const a = await admin("active");
    const b = await admin("tobedisabled");
    await disableUser(b.id); // ok — `a` still active
    expect(await countActiveAdmins()).toBe(1);
    // promoting a viewer would not change the guard; demoting `a` must still fail
    await expect(setUserRole(a.id, "viewer")).rejects.toBeInstanceOf(LastAdminError);
  });
});
