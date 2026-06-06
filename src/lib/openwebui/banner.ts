/**
 * Banner reconciliation helpers shared by the MCP ops (`ops.ts`) and the pairing
 * flow (`pairing.ts`). OpenWebUI's `POST /api/v1/configs/banners` is a full
 * replace, so we GET the list, swap Ladan's banner in by its stable id (leaving
 * every foreign banner untouched), and POST the merged list back — the same
 * idempotent pattern the tool-server registration uses.
 */
import type { OpenWebUiBanner, OpenWebUiClient } from "./client";

export type KnowledgeBannerInput = {
  id: string;
  content: string;
  /** info | warning | error | success (default "info"). */
  type?: string;
  dismissible?: boolean;
};

/** Set (replace-or-append by id) Ladan's banner; returns the persisted list. */
export async function setKnowledgeBanner(
  client: OpenWebUiClient,
  input: KnowledgeBannerInput,
): Promise<OpenWebUiBanner[]> {
  const existing = await client.getBanners();
  const banner: OpenWebUiBanner = {
    id: input.id,
    type: input.type ?? "info",
    title: "",
    content: input.content,
    dismissible: input.dismissible ?? true,
    // Fixed timestamp keeps a re-set idempotent (no churn); OpenWebUI only uses
    // it for display ordering.
    timestamp: 0,
  };
  const others = existing.filter((b) => b.id !== input.id);
  return client.setBanners([...others, banner]);
}

/** Remove Ladan's banner by id (leaves foreign banners in place). */
export async function clearKnowledgeBanner(
  client: OpenWebUiClient,
  id: string,
): Promise<OpenWebUiBanner[]> {
  const existing = await client.getBanners();
  const filtered = existing.filter((b) => b.id !== id);
  if (filtered.length === existing.length) return existing;
  return client.setBanners(filtered);
}
