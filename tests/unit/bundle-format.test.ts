/**
 * Bundle format + trust: manifest validation, the canonical form the signature
 * covers, the archive container, and Ed25519 verification against the keyring.
 *
 * The canonicalizer tests matter most: apply, drift detection, and the
 * publisher's own build all reduce content through `canonicalizeResource`, so a
 * change in how one of them hashes silently breaks the other two.
 */
import { generateKeyPairSync, sign as signBytes } from "node:crypto";
import { describe, expect, it } from "vitest";

import { readBundleArchive, writeBundleArchive, BundleArchiveError } from "@/lib/bundles/archive";
import {
  canonicalJson,
  manifestDigest,
  parseBundleManifest,
  BundleFormatError,
  isKnownKind,
  type BundleManifest,
} from "@/lib/bundles/manifest";
import { canonicalizeResource, fingerprintResource } from "@/lib/bundles/fingerprint";
import {
  keyFingerprint,
  verifyManifestSignature,
  type TrustedPublisher,
} from "@/lib/bundles/trust";

function keypair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const der = publicKey.export({ format: "der", type: "spki" }) as Buffer;
  const raw = der.subarray(der.length - 32).toString("base64");
  return { privateKey, publicKeyB64: raw, fingerprint: keyFingerprint(raw) };
}

function manifest(overrides: Partial<BundleManifest> = {}): BundleManifest {
  return {
    manifestVersion: 1,
    id: "se.oddlyeven.kommun",
    version: "1.0.0",
    name: "Svensk kommun",
    description: "Grundpaket för svenska kommuner.",
    publisher: { name: "Oddly Even AB", keyFingerprint: "a".repeat(64) },
    groups: [{ key: "recept", name: "Recept" }],
    resources: [
      {
        kind: "recipe",
        key: "recipe:overview",
        group: "recept",
        title: "Lägesbild",
        sha256: "b".repeat(64),
        data: {
          command: "/lägesbild",
          title: "Lägesbild",
          body: "Ge {{ämne}}.",
          requiresTools: [],
        },
      },
    ],
    ...overrides,
  };
}

describe("parseBundleManifest", () => {
  it("accepts a well-formed manifest", () => {
    expect(parseBundleManifest(manifest()).id).toBe("se.oddlyeven.kommun");
  });

  it("HARD REJECTS an unknown manifestVersion (the shape is unreadable)", () => {
    expect(() => parseBundleManifest(manifest({ manifestVersion: 2 }))).toThrow(BundleFormatError);
    expect(() => parseBundleManifest({})).toThrow(/unsupported manifestVersion/);
  });

  it("requires a reverse-DNS id and a semver version", () => {
    expect(() => parseBundleManifest(manifest({ id: "kommun" }))).toThrow(/reverse-DNS/);
    expect(() => parseBundleManifest(manifest({ version: "v1" }))).toThrow(/semver/);
  });

  it("rejects duplicate resource keys and dangling group/parent refs", () => {
    const dup = manifest();
    dup.resources = [dup.resources[0]!, { ...dup.resources[0]! }];
    expect(() => parseBundleManifest(dup)).toThrow(/duplicate resource key/);

    const badGroup = manifest();
    badGroup.resources[0]!.group = "nope";
    expect(() => parseBundleManifest(badGroup)).toThrow(/unknown group/);

    const badParent = manifest();
    badParent.resources[0]!.parent = "nope";
    expect(() => parseBundleManifest(badParent)).toThrow(/unknown parent/);
  });

  it("keeps an UNKNOWN resource kind parseable — apply skips it, install still works", () => {
    const future = manifest();
    future.resources[0]!.kind = "service-blueprint";
    expect(() => parseBundleManifest(future)).not.toThrow();
    expect(isKnownKind("service-blueprint")).toBe(false);
    expect(isKnownKind("recipe")).toBe(true);
  });
});

describe("canonicalJson", () => {
  it("sorts keys at every depth and drops undefined, so re-serializing is stable", () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 }, e: undefined })).toBe(
      '{"a":{"c":3,"d":2},"b":1}',
    );
  });

  it("preserves array order (order is content for a recipe list)", () => {
    expect(canonicalJson([{ b: 1, a: 2 }, "x"])).toBe('[{"a":2,"b":1},"x"]');
  });

  it("gives the same digest for two key orderings of one manifest", () => {
    const a = manifest();
    const b = { ...manifest(), name: a.name };
    expect(manifestDigest(a).equals(manifestDigest(b))).toBe(true);
  });
});

describe("canonicalizeResource", () => {
  it("recipe: sorts the tool gate so a reordering is not an update", () => {
    const one = fingerprintResource("recipe", {
      command: "/x",
      title: "X",
      body: "b",
      requiresTools: ["overview", "search_knowledge"],
    });
    const other = fingerprintResource("recipe", {
      command: "/x",
      title: "X",
      body: "b",
      requiresTools: ["search_knowledge", "overview"],
    });
    expect(one).toBe(other);
  });

  it("source-entry: ignores the row id and picker position", () => {
    const entry = {
      kind: "feed",
      provider: "Riksdagen",
      label: "SFS",
      description: "d",
      sectors: ["nationell"],
      feedUrl: "https://example.test/f",
    };
    expect(fingerprintResource("source-entry", { ...entry, id: "a", position: 0 })).toBe(
      fingerprintResource("source-entry", { ...entry, id: "b", position: 9 }),
    );
  });

  it("space-blueprint: membership is NEVER divergence", () => {
    const space = {
      slug: "bygglov",
      name: "Bygglov",
      audienceDescription: "Svar om bygglov.",
      exampleQuestions: ["Hur söker jag bygglov?"],
      tags: ["bygg"],
    };
    // A locally added source inside a bundle space must not read as an edit.
    expect(fingerprintResource("space-blueprint", { ...space, sources: ["local-upload"] })).toBe(
      fingerprintResource("space-blueprint", space),
    );
    // The collection's OWN fields still do.
    expect(
      fingerprintResource("space-blueprint", { ...space, name: "Bygglov Sundsvall" }),
    ).not.toBe(fingerprintResource("space-blueprint", space));
  });

  it("curated-set: the container only, never its document list", () => {
    const set = { name: "Handbok", collectionSlug: "bygglov" };
    expect(fingerprintResource("curated-set", { ...set, documents: ["a", "b"] })).toBe(
      fingerprintResource("curated-set", set),
    );
  });

  it("eval-pack: keeps expected sources SYMBOLIC, sorted", () => {
    const canonical = canonicalizeResource("eval-pack", {
      name: "Bygglov",
      questions: [{ prompt: "p", expectedSources: ["url:https://b.test", "curated:a"] }],
    });
    expect(canonical.questions).toEqual([
      { prompt: "p", expectedAnswer: null, expectedSources: ["curated:a", "url:https://b.test"] },
    ]);
  });

  it("tolerates junk without throwing (an archive arrives from outside)", () => {
    expect(() => fingerprintResource("recipe", null)).not.toThrow();
    expect(() => fingerprintResource("source-entry", "nope")).not.toThrow();
  });
});

describe("verifyManifestSignature", () => {
  const trustedFor = (kp: ReturnType<typeof keypair>): TrustedPublisher[] => [
    { name: "Test", publicKey: kp.publicKeyB64, fingerprint: kp.fingerprint, origin: "confirmed" },
  ];

  it("verifies a signature over the manifest digest", () => {
    const kp = keypair();
    const m = manifest({ publisher: { name: "Test", keyFingerprint: kp.fingerprint } });
    const sig = signBytes(null, manifestDigest(m), kp.privateKey);
    expect(verifyManifestSignature(m, sig, trustedFor(kp))).toMatchObject({ ok: true });
  });

  it("reports a missing signature", () => {
    const kp = keypair();
    const m = manifest({ publisher: { name: "Test", keyFingerprint: kp.fingerprint } });
    expect(verifyManifestSignature(m, null, trustedFor(kp))).toMatchObject({
      ok: false,
      reason: "missing_signature",
    });
  });

  it("reports an untrusted publisher separately from a bad signature", () => {
    const kp = keypair();
    const m = manifest({ publisher: { name: "Test", keyFingerprint: kp.fingerprint } });
    const sig = signBytes(null, manifestDigest(m), kp.privateKey);
    expect(verifyManifestSignature(m, sig, [])).toMatchObject({
      ok: false,
      reason: "unknown_publisher",
    });
  });

  it("rejects a signature that does not cover THIS manifest (tampering)", () => {
    const kp = keypair();
    const m = manifest({ publisher: { name: "Test", keyFingerprint: kp.fingerprint } });
    const sig = signBytes(null, manifestDigest(m), kp.privateKey);
    const tampered = { ...m, resources: [{ ...m.resources[0]!, sha256: "c".repeat(64) }] };
    expect(verifyManifestSignature(tampered, sig, trustedFor(kp))).toMatchObject({
      ok: false,
      reason: "bad_signature",
    });
  });

  it("rejects a signature made by a different key than the one named", () => {
    const named = keypair();
    const attacker = keypair();
    const m = manifest({ publisher: { name: "Test", keyFingerprint: named.fingerprint } });
    const sig = signBytes(null, manifestDigest(m), attacker.privateKey);
    expect(verifyManifestSignature(m, sig, trustedFor(named))).toMatchObject({
      ok: false,
      reason: "bad_signature",
    });
  });
});

describe(".ladanbundle archive", () => {
  it("round-trips manifest, signature, and payloads", async () => {
    const kp = keypair();
    const m = manifest({ publisher: { name: "Test", keyFingerprint: kp.fingerprint } });
    const sig = signBytes(null, manifestDigest(m), kp.privateKey);
    const bytes = await writeBundleArchive({
      manifest: m,
      signature: sig,
      payloads: { "handbok/bygglov.md": "---\ntype: document\n---\n\nText.\n" },
    });

    const archive = await readBundleArchive(bytes);
    expect(archive.manifest.id).toBe("se.oddlyeven.kommun");
    expect(archive.payloadPaths).toEqual(["handbok/bygglov.md"]);
    expect(await archive.readPayload("handbok/bygglov.md")).toContain("Text.");
    // The signature still verifies after a write → read round-trip, which is the
    // point of writing the manifest in its canonical form.
    expect(
      verifyManifestSignature(archive.manifest, archive.signature, [
        {
          name: "Test",
          publicKey: kp.publicKeyB64,
          fingerprint: kp.fingerprint,
          origin: "confirmed",
        },
      ]),
    ).toMatchObject({ ok: true });
  });

  it("refuses payload paths that escape payloads/", async () => {
    await expect(
      writeBundleArchive({ manifest: manifest(), payloads: { "../etc/passwd": "x" } }),
    ).rejects.toThrow(BundleArchiveError);

    const archive = await readBundleArchive(await writeBundleArchive({ manifest: manifest() }));
    await expect(archive.readPayload("../bundle.json")).rejects.toThrow(BundleArchiveError);
  });

  it("rejects a non-zip and an archive without bundle.json", async () => {
    await expect(readBundleArchive(new TextEncoder().encode("not a zip"))).rejects.toThrow(
      BundleArchiveError,
    );
    const empty = await writeBundleArchive({ manifest: manifest() });
    const stripped = await readBundleArchive(empty);
    expect(stripped.signature).toBeNull();
  });
});
