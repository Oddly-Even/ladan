import { z } from "zod";

import { BUNDLE_REVIEW_RESOLUTIONS } from "@/lib/bundles/types";

/**
 * Operator-editable shapes for the bundle surface. `*Shape` is reused by the
 * web action and the management registry entry, per the command-layer
 * convention, so the MCP `inputSchema` is derived rather than hand-written.
 *
 * The archive travels as base64 because the management MCP has no binary
 * channel; the web action encodes the uploaded file the same way, so both
 * adapters hand the command identical input.
 */
const ArchiveShape = {
  archiveBase64: z
    .string()
    .min(1)
    .max(180_000_000)
    .describe("The .ladanbundle archive, base64-encoded."),
};

export const PreviewBundleShape = { ...ArchiveShape };
export const PreviewBundleSchema = z.object(PreviewBundleShape);
export type PreviewBundleInput = z.infer<typeof PreviewBundleSchema>;

export const InstallBundleShape = {
  ...ArchiveShape,
  selectedGroups: z
    .array(z.string().min(1).max(120))
    .max(50)
    .describe(
      "Group keys to apply (from preview_bundle). Every other group is recorded as declined, so its future members do not auto-add.",
    ),
  acknowledgeUnverified: z
    .boolean()
    .default(false)
    .describe(
      "Proceed with a bundle whose signature does not verify. Air-gapped import only; the install is audited and the bundle is marked unverified forever after.",
    ),
};
export const InstallBundleSchema = z.object(InstallBundleShape);
export type InstallBundleInput = z.infer<typeof InstallBundleSchema>;

export const StageBundleUpdateShape = { ...ArchiveShape };
export const StageBundleUpdateSchema = z.object(StageBundleUpdateShape);
export type StageBundleUpdateInput = z.infer<typeof StageBundleUpdateSchema>;

export const BundleIdShape = {
  bundleId: z.string().uuid().describe("Installed bundle id (from list_bundles)."),
};
export const BundleIdSchema = z.object(BundleIdShape);
export type BundleIdInput = z.infer<typeof BundleIdSchema>;

export const ApplyBundleUpdatesShape = {
  ...BundleIdShape,
  resourceKeys: z
    .array(z.string().min(1).max(200))
    .max(5000)
    .optional()
    .describe(
      "Restrict the batch to these resource keys. Omit to apply every clean update (upstream changed, nothing local diverged).",
    ),
};
export const ApplyBundleUpdatesSchema = z.object(ApplyBundleUpdatesShape);
export type ApplyBundleUpdatesInput = z.infer<typeof ApplyBundleUpdatesSchema>;

export const ResolveBundleReviewShape = {
  ...BundleIdShape,
  resourceKey: z.string().min(1).max(200).describe("The conflicting resource's key."),
  resolution: z
    .enum(BUNDLE_REVIEW_RESOLUTIONS)
    .describe(
      "adopt = take the publisher's version; keep = keep yours but ADVANCE the baseline, so you are only asked again if upstream changes again; detach = leave bundle management permanently.",
    ),
};
export const ResolveBundleReviewSchema = z.object(ResolveBundleReviewShape);
export type ResolveBundleReviewInput = z.infer<typeof ResolveBundleReviewSchema>;

export const RemoveBundleShape = {
  ...BundleIdShape,
  removeInstalledSources: z
    .boolean()
    .default(false)
    .describe(
      "Also delete sources installed from this bundle's catalog entries. Default false — installed sources are the operator's, not the bundle's.",
    ),
};
export const RemoveBundleSchema = z.object(RemoveBundleShape);
export type RemoveBundleInput = z.infer<typeof RemoveBundleSchema>;

export const TrustBundlePublisherShape = {
  name: z.string().min(1).max(200).describe("Display name for the publisher."),
  publicKey: z.string().min(1).max(200).describe("Raw Ed25519 public key, base64 (32 bytes)."),
  fingerprint: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .describe(
      "sha256 of the raw key, confirmed out of band. The key is rejected unless it hashes to exactly this.",
    ),
};
export const TrustBundlePublisherSchema = z.object(TrustBundlePublisherShape);
export type TrustBundlePublisherInput = z.infer<typeof TrustBundlePublisherSchema>;

export const UntrustBundlePublisherShape = {
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
};
export const UntrustBundlePublisherSchema = z.object(UntrustBundlePublisherShape);
export type UntrustBundlePublisherInput = z.infer<typeof UntrustBundlePublisherSchema>;
