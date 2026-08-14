/**
 * The `bundle.json` manifest — a NEW format that WRAPS OKF, not an OKF
 * extension. OKF describes a curated document set; a bundle describes a whole
 * vertical configuration (catalog entries, recipes, spaces, evals, tag seeds)
 * of which curated documents are one kind.
 *
 * Every resource carries its own `sha256` over the canonical form of its
 * content (`./fingerprint`). That per-resource digest is the "upstream" leg of
 * the three-way update engine, and the manifest digest the signature covers is
 * derived from the whole manifest, so tampering with one resource invalidates
 * the bundle.
 *
 * Compatibility rules, both deliberate:
 *   - unknown `manifestVersion` ⇒ HARD REJECT (the shape itself is unreadable);
 *   - unknown resource `kind` ⇒ SKIP with a "needs a newer Ladan" note, so a
 *     bundle may carry resources for a later release and still install.
 */
import { createHash } from "node:crypto";
import { z } from "zod";

import { BUNDLE_MANIFEST_VERSION, BUNDLE_RESOURCE_KINDS } from "./types";

/** Reverse-DNS bundle id, e.g. `se.oddlyeven.kommun`. */
const BundleKeySchema = z
  .string()
  .min(3)
  .max(120)
  .regex(
    /^[a-z0-9]+(?:[-.][a-z0-9]+)+$/,
    "bundle id must be reverse-DNS, e.g. se.oddlyeven.kommun",
  );

/** Plain semver (no build metadata) — bundles are ordered, not tagged. */
export const SemverSchema = z
  .string()
  .regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/, "version must be semver, e.g. 1.2.0");

const Sha256Schema = z.string().regex(/^[0-9a-f]{64}$/, "sha256 must be 64 lowercase hex chars");

/**
 * A resource kind the manifest declares. Kept a free string here — an unknown
 * kind must survive parsing so apply can report "needs a newer Ladan" instead of
 * rejecting the whole bundle. `isKnownKind` narrows it afterwards.
 */
const ResourceKindSchema = z.string().min(1).max(60);

export const BundleResourceManifestSchema = z.object({
  kind: ResourceKindSchema,
  /** Stable id within the bundle — the reconciliation key across versions. */
  key: z.string().min(1).max(200),
  /** Selection group. Declining a group records it, so its future members don't auto-add. */
  group: z.string().min(1).max(120),
  /** Operator-facing label for the selection tree and the review queue. */
  title: z.string().min(1).max(300),
  /** sha256 of the resource's canonical content — the upstream leg of the merge. */
  sha256: Sha256Schema,
  /** Inline content, for kinds small enough not to need a payload file. */
  data: z.unknown().optional(),
  /** Path inside `payloads/` for file-backed kinds (curated documents). */
  payload: z.string().min(1).max(400).optional(),
  /** For a `curated-doc`: the `curated-set` resource key it belongs to. */
  parent: z.string().min(1).max(200).optional(),
});
export type BundleResourceManifest = z.infer<typeof BundleResourceManifestSchema>;

export const BundleManifestSchema = z.object({
  manifestVersion: z.number().int().positive(),
  id: BundleKeySchema,
  version: SemverSchema,
  name: z.string().min(1).max(200),
  description: z.string().min(1).max(2000),
  publisher: z.object({
    name: z.string().min(1).max(200),
    /** sha256 of the raw Ed25519 public key — what the trust store pins. */
    keyFingerprint: Sha256Schema,
  }),
  /** Compatibility gate. `ladan` is a semver range checked at install. */
  requires: z.object({ ladan: z.string().min(1).max(60).optional() }).optional(),
  groups: z
    .array(
      z.object({
        key: z.string().min(1).max(120),
        name: z.string().min(1).max(200),
        description: z.string().max(1000).optional(),
      }),
    )
    .min(1)
    .max(50),
  resources: z.array(BundleResourceManifestSchema).max(5000),
});
export type BundleManifest = z.infer<typeof BundleManifestSchema>;

export class BundleFormatError extends Error {}

/**
 * Parse and validate `bundle.json`. Rejects an unknown `manifestVersion` before
 * anything else: a manifest we cannot read is not a manifest we may guess at.
 */
export function parseBundleManifest(raw: unknown): BundleManifest {
  const version = (raw as { manifestVersion?: unknown } | null)?.manifestVersion;
  if (version !== BUNDLE_MANIFEST_VERSION) {
    throw new BundleFormatError(
      `unsupported manifestVersion ${String(version)} — this Ladan build reads version ${BUNDLE_MANIFEST_VERSION}`,
    );
  }
  const parsed = BundleManifestSchema.safeParse(raw);
  if (!parsed.success) {
    throw new BundleFormatError(
      `invalid bundle.json: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
    );
  }
  const manifest = parsed.data;

  const seen = new Set<string>();
  for (const r of manifest.resources) {
    if (seen.has(r.key)) throw new BundleFormatError(`duplicate resource key "${r.key}"`);
    seen.add(r.key);
  }
  const groups = new Set(manifest.groups.map((g) => g.key));
  for (const r of manifest.resources) {
    if (!groups.has(r.group)) {
      throw new BundleFormatError(`resource "${r.key}" references unknown group "${r.group}"`);
    }
    if (r.parent && !seen.has(r.parent)) {
      throw new BundleFormatError(`resource "${r.key}" references unknown parent "${r.parent}"`);
    }
  }
  return manifest;
}

/** Whether this build can apply a resource of this kind. */
export function isKnownKind(kind: string): kind is (typeof BUNDLE_RESOURCE_KINDS)[number] {
  return (BUNDLE_RESOURCE_KINDS as readonly string[]).includes(kind);
}

/**
 * Deterministic JSON: object keys sorted at every depth, arrays kept in order
 * (order is content for a recipe list). The signature and every resource digest
 * are taken over this form, so re-serializing a manifest can never change what
 * was signed.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortDeep(value));
}

function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortDeep);
  if (value && typeof value === "object" && !(value instanceof Date)) {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return Object.fromEntries(entries.map(([k, v]) => [k, sortDeep(v)]));
  }
  return value;
}

/** The digest the signature covers: sha256 over the canonical manifest. */
export function manifestDigest(manifest: BundleManifest): Buffer {
  return createHash("sha256").update(canonicalJson(manifest)).digest();
}
