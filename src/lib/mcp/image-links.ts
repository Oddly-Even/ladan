/**
 * Turn inline Markdown image references into typed MCP `resource_link` content
 * blocks — the by-the-book structured signal for images, emitted alongside the
 * inline `![](…)` Markdown so a host can render either surface (and dedup the
 * typed block against the inline token by exact URL). Shared by every tool that
 * returns indexed content with images (`search_knowledge`, `deep_retrieve`, the
 * file-workbench `qa` answer).
 *
 * Each link: `uri` reused verbatim (dedup-able), `name` from the alt text,
 * `mimeType` set only when inferable from the URL, and `audience: ["user"]` to
 * mark it display-only per the spec's annotation gate.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { type ImageRef, imageMimeFromUrl } from "@/lib/files/image-rewrite";

/** Cap on typed image links per emission — guards a figure-heavy source from flooding a result. */
export const MAX_IMAGE_LINKS = 8;

export function imageRefsToResourceLinks(
  refs: ImageRef[],
  cap: number = MAX_IMAGE_LINKS,
): CallToolResult["content"] {
  const seen = new Set<string>();
  const out: CallToolResult["content"] = [];
  for (const { alt, url } of refs) {
    if (!url || seen.has(url)) continue;
    seen.add(url);
    if (out.length >= cap) break;
    const mimeType = imageMimeFromUrl(url);
    out.push({
      type: "resource_link",
      uri: url,
      name: alt.trim() || "image",
      ...(mimeType ? { mimeType } : {}),
      annotations: { audience: ["user"] },
    });
  }
  return out;
}
