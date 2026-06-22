/**
 * Catalog matching + fetch hygiene for the standby-provider picker
 * (`src/lib/providers/provider-catalog.ts`): variant wire-id
 * classification rules and the defensive `GET /models` parse. The fetch
 * is injected — no network, no DB.
 */
import { describe, expect, it } from "vitest";

import {
  listProviderModelIds,
  matchWireModelId,
  type FetchLike,
} from "@/lib/providers/provider-catalog";
import { encryptString } from "@/lib/crypto/encryption";
import type { ProviderCredentialRow } from "@/lib/providers/types";

describe("matchWireModelId", () => {
  it("exact case-sensitive match wins even when variants also exist", () => {
    expect(
      matchWireModelId("multilingual-e5-large-instruct", [
        "intfloat/multilingual-e5-large-instruct",
        "multilingual-e5-large-instruct",
      ]),
    ).toEqual({ kind: "exact" });
  });

  it("classifies a case-only difference as a variant carrying the catalog casing", () => {
    expect(matchWireModelId("Whisper-1", ["whisper-1"])).toEqual({
      kind: "variant",
      candidates: ["whisper-1"],
    });
  });

  it("matches basenames in both directions", () => {
    // Catalog prefixes, target is bare.
    expect(
      matchWireModelId("multilingual-e5-large-instruct", [
        "intfloat/multilingual-e5-large-instruct",
      ]),
    ).toEqual({ kind: "variant", candidates: ["intfloat/multilingual-e5-large-instruct"] });
    // Target prefixes, catalog is bare.
    expect(
      matchWireModelId("intfloat/multilingual-e5-large-instruct", [
        "multilingual-e5-large-instruct",
      ]),
    ).toEqual({ kind: "variant", candidates: ["multilingual-e5-large-instruct"] });
    // Different orgs, same basename.
    expect(matchWireModelId("orgA/embed-v1", ["orgB/embed-v1"])).toEqual({
      kind: "variant",
      candidates: ["orgB/embed-v1"],
    });
  });

  it("keeps multiple candidates in catalog order, deduped", () => {
    expect(
      matchWireModelId("embed-v1", ["orgB/embed-v1", "orgA/embed-v1", "orgB/embed-v1"]),
    ).toEqual({
      kind: "variant",
      candidates: ["orgB/embed-v1", "orgA/embed-v1"],
    });
  });

  it("does not match partial suffixes", () => {
    expect(matchWireModelId("e5-large", ["intfloat/e5-large-instruct"])).toEqual({
      kind: "not_found",
    });
    expect(matchWireModelId("e5-large-instruct", ["e5-large"])).toEqual({ kind: "not_found" });
  });

  it("returns not_found on an empty or unrelated catalog", () => {
    expect(matchWireModelId("embed-v1", [])).toEqual({ kind: "not_found" });
    expect(matchWireModelId("embed-v1", ["whisper-1", "gpt-x"])).toEqual({ kind: "not_found" });
  });
});

function cred(overrides: Partial<ProviderCredentialRow> = {}): ProviderCredentialRow {
  return {
    id: "00000000-0000-0000-0000-000000000001",
    kind: "openai-compatible",
    label: "test",
    baseUrl: "https://models.example/v1",
    apiKeyEncrypted: encryptString("sk-test"),
    apiKeyPreview: "test",
    dataLocality: "external",
    createdAt: new Date(0),
    ...overrides,
  };
}

function fetchReturning(body: unknown, status = 200): FetchLike {
  return async () => new Response(JSON.stringify(body), { status });
}

describe("listProviderModelIds", () => {
  it("parses the OpenAI list envelope, skipping non-string ids", async () => {
    const ids = await listProviderModelIds(
      cred(),
      fetchReturning({ data: [{ id: "a" }, { id: 7 }, {}, { id: "b" }] }),
    );
    expect(ids).toEqual(["a", "b"]);
  });

  it("builds the URL from baseUrl (trailing slash stripped) with a Bearer header", async () => {
    let seenUrl = "";
    let seenAuth: string | null = null;
    const fetchImpl: FetchLike = async (input, init) => {
      seenUrl = String(input);
      seenAuth = new Headers(init?.headers).get("authorization");
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    };
    await listProviderModelIds(cred({ baseUrl: "https://models.example/v1/" }), fetchImpl);
    expect(seenUrl).toBe("https://models.example/v1/models");
    expect(seenAuth).toBe("Bearer sk-test");
  });

  it("defaults to the OpenAI base URL when the credential has none", async () => {
    let seenUrl = "";
    const fetchImpl: FetchLike = async (input) => {
      seenUrl = String(input);
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    };
    await listProviderModelIds(cred({ kind: "openai", baseUrl: null }), fetchImpl);
    expect(seenUrl).toBe("https://api.openai.com/v1/models");
  });

  it("returns null on non-OK, network error, or malformed body", async () => {
    expect(await listProviderModelIds(cred(), fetchReturning({ data: [] }, 503))).toBeNull();
    expect(
      await listProviderModelIds(cred(), async () => {
        throw new Error("ECONNREFUSED");
      }),
    ).toBeNull();
    expect(await listProviderModelIds(cred(), fetchReturning({ models: ["a"] }))).toBeNull();
    expect(
      await listProviderModelIds(cred(), async () => new Response("not json", { status: 200 })),
    ).toBeNull();
  });
});
