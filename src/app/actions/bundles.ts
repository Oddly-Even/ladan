"use server";

import { revalidatePath } from "next/cache";

import { authzFromSession } from "@/lib/auth/authz";
import {
  applyBundleUpdatesCommand,
  installBundleCommand,
  listBundlePublishersCommand,
  listBundlesCommand,
  loadBundleCommand,
  previewBundleCommand,
  previewBundleRemovalCommand,
  removeBundleCommand,
  resolveBundleReviewCommand,
  stageBundleUpdateCommand,
  trustBundlePublisherCommand,
  untrustBundlePublisherCommand,
} from "@/lib/commands/bundles";
import {
  ApplyBundleUpdatesSchema,
  BundleIdSchema,
  InstallBundleSchema,
  PreviewBundleSchema,
  RemoveBundleSchema,
  ResolveBundleReviewSchema,
  StageBundleUpdateSchema,
  TrustBundlePublisherSchema,
  UntrustBundlePublisherSchema,
} from "@/lib/schemas/bundles";

/**
 * Web adapter for `/bundles` ("Paket"). The command owns authz + audit; these
 * only build the `AuthzContext`, parse, and revalidate.
 *
 * The archive travels as base64 so the web upload and the management MCP op
 * hand the command byte-identical input.
 */
export async function listBundlesAction() {
  return listBundlesCommand(await authzFromSession());
}

export async function loadBundleAction(input: unknown) {
  return loadBundleCommand(await authzFromSession(), BundleIdSchema.parse(input));
}

export async function previewBundleAction(input: unknown) {
  return previewBundleCommand(await authzFromSession(), PreviewBundleSchema.parse(input));
}

export async function installBundleAction(input: unknown) {
  const result = await installBundleCommand(
    await authzFromSession(),
    InstallBundleSchema.parse(input),
  );
  revalidatePath("/bundles");
  return result;
}

export async function stageBundleUpdateAction(input: unknown) {
  const result = await stageBundleUpdateCommand(
    await authzFromSession(),
    StageBundleUpdateSchema.parse(input),
  );
  revalidatePath("/bundles");
  return result;
}

export async function applyBundleUpdatesAction(input: unknown) {
  const result = await applyBundleUpdatesCommand(
    await authzFromSession(),
    ApplyBundleUpdatesSchema.parse(input),
  );
  revalidatePath("/bundles");
  return result;
}

export async function resolveBundleReviewAction(input: unknown) {
  const result = await resolveBundleReviewCommand(
    await authzFromSession(),
    ResolveBundleReviewSchema.parse(input),
  );
  revalidatePath("/bundles");
  return result;
}

export async function previewBundleRemovalAction(input: unknown) {
  return previewBundleRemovalCommand(await authzFromSession(), BundleIdSchema.parse(input));
}

export async function removeBundleAction(input: unknown) {
  const result = await removeBundleCommand(
    await authzFromSession(),
    RemoveBundleSchema.parse(input),
  );
  revalidatePath("/bundles");
  return result;
}

export async function listBundlePublishersAction() {
  return listBundlePublishersCommand(await authzFromSession());
}

export async function trustBundlePublisherAction(input: unknown) {
  const result = await trustBundlePublisherCommand(
    await authzFromSession(),
    TrustBundlePublisherSchema.parse(input),
  );
  revalidatePath("/bundles");
  return result;
}

export async function untrustBundlePublisherAction(input: unknown) {
  const result = await untrustBundlePublisherCommand(
    await authzFromSession(),
    UntrustBundlePublisherSchema.parse(input),
  );
  revalidatePath("/bundles");
  return result;
}
