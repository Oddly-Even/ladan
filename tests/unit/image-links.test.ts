/**
 * Unit coverage for `imageRefsToResourceLinks` — the shared inline-image →
 * typed `resource_link` mapping used by search_knowledge / deep_retrieve / qa.
 */
import { describe, expect, it } from "vitest";
import { imageRefsToResourceLinks, MAX_IMAGE_LINKS } from "@/lib/mcp/image-links";

describe("imageRefsToResourceLinks", () => {
  it("maps a ref to a display-only image resource_link with inferred mimeType", () => {
    const [block] = imageRefsToResourceLinks([
      { alt: "A diagram", url: "https://h/api/assets/abc.png?sig=z" },
    ]);
    expect(block).toMatchObject({
      type: "resource_link",
      uri: "https://h/api/assets/abc.png?sig=z",
      name: "A diagram",
      mimeType: "image/png",
      annotations: { audience: ["user"] },
    });
  });

  it("falls back to a generic name and omits mimeType when not inferable", () => {
    const [block] = imageRefsToResourceLinks([
      { alt: "", url: "https://h/api/assets/abc?sig=z" }, // extensionless → no mimeType
    ]) as Array<{ name: string; mimeType?: string }>;
    expect(block!.name).toBe("image");
    expect(block!.mimeType).toBeUndefined();
  });

  it("dedups by URL", () => {
    const out = imageRefsToResourceLinks([
      { alt: "x", url: "https://h/a.png" },
      { alt: "x again", url: "https://h/a.png" },
      { alt: "y", url: "https://h/b.png" },
    ]);
    expect(out).toHaveLength(2);
  });

  it("caps the number of links", () => {
    const refs = Array.from({ length: MAX_IMAGE_LINKS + 5 }, (_, i) => ({
      alt: `img ${i}`,
      url: `https://h/${i}.png`,
    }));
    expect(imageRefsToResourceLinks(refs)).toHaveLength(MAX_IMAGE_LINKS);
  });

  it("returns nothing for no refs", () => {
    expect(imageRefsToResourceLinks([])).toEqual([]);
  });
});
