/**
 * Provider-credential update — label/baseUrl edits and API-key rotation
 * (the operator's recovery path after revoking a key at the provider, since
 * delete is blocked while models reference the credential).
 */
import { afterAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { providerCredential } from "@/lib/db/schema";
import { decryptString } from "@/lib/crypto/encryption";
import {
  createProviderCredential,
  loadProviderCredential,
  updateProviderCredential,
} from "@/lib/providers/credentials";

const UNKNOWN_ID = "00000000-0000-0000-0000-000000000000";
const created: string[] = [];

// (kind, label) is unique — give every test its own label.
let n = 0;
async function makeCredential() {
  const row = await createProviderCredential({
    kind: "openai-compatible",
    label: `rotate-me-${++n}`,
    baseUrl: "https://old.example/v1",
    apiKey: "sk-original-aaaa",
  });
  created.push(row.id);
  return row;
}

afterAll(async () => {
  for (const id of created) {
    await db.delete(providerCredential).where(eq(providerCredential.id, id));
  }
});

describe("updateProviderCredential", () => {
  it("updates label and baseUrl without touching the stored key", async () => {
    const cred = await makeCredential();
    const updated = await updateProviderCredential(cred.id, {
      label: "renamed",
      baseUrl: "https://new.example/v1",
    });
    expect(updated?.label).toBe("renamed");
    expect(updated?.baseUrl).toBe("https://new.example/v1");
    expect(updated?.apiKeyPreview).toBe(cred.apiKeyPreview);
    const full = await loadProviderCredential(cred.id);
    expect(decryptString(full!.apiKeyEncrypted)).toBe("sk-original-aaaa");
  });

  it("rotates the API key: ciphertext + preview replaced", async () => {
    const cred = await makeCredential();
    const updated = await updateProviderCredential(cred.id, { apiKey: "sk-rotated-bbbb" });
    expect(updated?.apiKeyPreview).not.toBe(cred.apiKeyPreview);
    const full = await loadProviderCredential(cred.id);
    expect(decryptString(full!.apiKeyEncrypted)).toBe("sk-rotated-bbbb");
    // Public shape never carries the ciphertext.
    expect(updated && "apiKeyEncrypted" in updated).toBe(false);
  });

  it("rejects clearing baseUrl on an openai-compatible credential", async () => {
    const cred = await makeCredential();
    await expect(updateProviderCredential(cred.id, { baseUrl: null })).rejects.toThrow(
      /require a baseUrl/,
    );
  });

  it("returns the current row for an empty patch and null for unknown ids", async () => {
    const cred = await makeCredential();
    const noop = await updateProviderCredential(cred.id, {});
    expect(noop?.label).toBe(cred.label);
    expect(await updateProviderCredential(UNKNOWN_ID, { label: "x" })).toBeNull();
  });
});
