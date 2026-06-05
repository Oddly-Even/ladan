/**
 * Integration tests for the OpenWebUI-connection command layer: encryption
 * round-trip through the service, the "empty token keeps the stored one"
 * update rule, audit coverage of every mutation, and the admin-only gate.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog, openwebuiConnection } from "@/lib/db/schema";
import { AuthzError, makeAuthzContext } from "@/lib/auth/authz-context";
import { abilityForRole } from "@/lib/auth/rbac";
import {
  createOpenWebUiConnectionCommand,
  deleteOpenWebUiConnectionCommand,
  listOpenWebUiConnectionsCommand,
  updateOpenWebUiConnectionCommand,
} from "@/lib/commands/openwebui";
import { loadConnectionSecret } from "@/lib/openwebui/connection";

const ADMIN = makeAuthzContext({
  actorKind: "operator",
  actorRef: "00000000-0000-0000-0000-000000000001",
  ability: abilityForRole("admin"),
});

async function auditRows(action: string, targetId: string) {
  return db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.action, action), eq(auditLog.targetId, targetId)));
}

beforeEach(async () => {
  await db.delete(openwebuiConnection);
});

afterAll(async () => {
  await db.delete(openwebuiConnection);
});

describe("OpenWebUI connection commands", () => {
  it("creates a connection, encrypts the token, and audits the create", async () => {
    const created = await createOpenWebUiConnectionCommand(ADMIN, {
      label: "Prod",
      baseUrl: "https://chat.example.org/",
      adminToken: "sk-super-secret-token-value",
    });

    // Public shape carries the preview, never the ciphertext.
    expect(created).not.toHaveProperty("adminTokenEncrypted");
    expect(created.adminTokenPreview).toBe("alue");
    // Trailing slash normalized off.
    expect(created.baseUrl).toBe("https://chat.example.org");

    // The token decrypts back to the original cleartext.
    const secret = await loadConnectionSecret(created.id);
    expect(secret).toEqual({
      baseUrl: "https://chat.example.org",
      token: "sk-super-secret-token-value",
    });

    // Audit row landed with the token redacted.
    const rows = await auditRows("admin.openwebui_connection.create", created.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.result).toBe("ok");
    expect((rows[0]!.params as { adminToken?: string }).adminToken).toBe("[REDACTED]");
  });

  it("keeps the stored token when an update omits it, and replaces it when given", async () => {
    const created = await createOpenWebUiConnectionCommand(ADMIN, {
      label: "Prod",
      baseUrl: "https://chat.example.org",
      adminToken: "first-token-aaaa",
    });

    // Update label only — token field omitted.
    await updateOpenWebUiConnectionCommand(ADMIN, created.id, {
      label: "Production",
      baseUrl: "https://chat.example.org",
    });
    let secret = await loadConnectionSecret(created.id);
    expect(secret?.token).toBe("first-token-aaaa");
    const connections = await listOpenWebUiConnectionsCommand(ADMIN);
    expect(connections.find((c) => c.id === created.id)?.label).toBe("Production");

    // Update with a new token — replaced.
    await updateOpenWebUiConnectionCommand(ADMIN, created.id, {
      label: "Production",
      baseUrl: "https://chat.example.org",
      adminToken: "second-token-bbbb",
    });
    secret = await loadConnectionSecret(created.id);
    expect(secret?.token).toBe("second-token-bbbb");
  });

  it("deletes a connection and audits the delete", async () => {
    const created = await createOpenWebUiConnectionCommand(ADMIN, {
      label: "Temp",
      baseUrl: "https://chat.example.org",
      adminToken: "throwaway-token",
    });
    const res = await deleteOpenWebUiConnectionCommand(ADMIN, created.id);
    expect(res).toEqual({ found: true });
    expect(await loadConnectionSecret(created.id)).toBeNull();

    const rows = await auditRows("admin.openwebui_connection.delete", created.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.result).toBe("ok");
  });

  it("denies non-admin operators", async () => {
    const editor = makeAuthzContext({
      actorKind: "operator",
      actorRef: "00000000-0000-0000-0000-000000000002",
      ability: abilityForRole("editor"),
    });
    // `authz.require` throws synchronously, before the command builds a promise.
    expect(() =>
      createOpenWebUiConnectionCommand(editor, {
        label: "Nope",
        baseUrl: "https://chat.example.org",
        adminToken: "x",
      }),
    ).toThrow(AuthzError);
  });
});
