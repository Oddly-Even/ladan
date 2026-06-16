/**
 * OKF internal-link extraction. Links are plain GFM markdown links to other
 * concepts' `.md` files; relative targets resolve against the linking doc's
 * CONTAINING DIRECTORY. External URLs, image nodes, anchors, and non-.md targets
 * are ignored; root-escaping or invalid targets surface as `unresolvable`.
 */
import { describe, expect, it } from "vitest";

import { extractOkfLinks, resolveLinkTarget, rewriteOkfLinksToHref } from "@/lib/curated/links";

describe("resolveLinkTarget", () => {
  const self = "services/permits/building";

  it("resolves a bundle-root absolute link", () => {
    expect(resolveLinkTarget("/services/contact.md", self)).toEqual({
      conceptId: "services/contact",
    });
  });

  it("resolves a relative link against the containing directory", () => {
    // ./fees.md from services/permits/building -> services/permits/fees
    expect(resolveLinkTarget("./fees.md", self)).toEqual({ conceptId: "services/permits/fees" });
  });

  it("resolves ../ relative links", () => {
    expect(resolveLinkTarget("../contact.md", self)).toEqual({ conceptId: "services/contact" });
  });

  it("strips #hash and ?query before resolving", () => {
    expect(resolveLinkTarget("./fees.md#rates", self)).toEqual({
      conceptId: "services/permits/fees",
    });
  });

  it("ignores external and non-.md targets", () => {
    expect(resolveLinkTarget("https://example.com/x.md", self)).toBeNull();
    expect(resolveLinkTarget("mailto:a@b.se", self)).toBeNull();
    expect(resolveLinkTarget("./image.png", self)).toBeNull();
    expect(resolveLinkTarget("#section", self)).toBeNull();
  });

  it("marks a root-escaping target as unresolvable", () => {
    expect(resolveLinkTarget("../../../../etc.md", self)).toEqual({
      unresolvable: "../../../../etc.md",
    });
  });
});

describe("extractOkfLinks", () => {
  it("collects resolved targets and skips images + self-links", () => {
    const md = [
      "See [fees](./fees.md) and [contact](/services/contact.md).",
      "An image ![logo](/logo.png) is not a link.",
      "A self link [me](./building.md) is dropped.",
      "External [site](https://x.se) ignored.",
    ].join("\n\n");
    const { resolved, unresolvable } = extractOkfLinks(md, "services/permits/building");
    expect(resolved.sort()).toEqual(["services/contact", "services/permits/fees"]);
    expect(unresolvable).toEqual([]);
  });

  it("finds links inside tables (GFM)", () => {
    const md = ["| Doc |", "| --- |", "| [fees](./fees.md) |"].join("\n");
    const { resolved } = extractOkfLinks(md, "services/permits/building");
    expect(resolved).toContain("services/permits/fees");
  });

  it("reports root-escaping links as unresolvable", () => {
    const md = "Broken [x](../../../x.md)";
    const { resolved, unresolvable } = extractOkfLinks(md, "a/b");
    expect(resolved).toEqual([]);
    expect(unresolvable).toEqual(["../../../x.md"]);
  });
});

describe("rewriteOkfLinksToHref", () => {
  const href = (id: string) => `/sv/collections/manual/browse/curated/curated/${id}.md`;

  it("rewrites absolute and relative internal links, leaving external untouched", () => {
    const md =
      "släng inte i [garbage](/services/garbage.md) or [fees](./fees.md), see [x](https://x.se)";
    const out = rewriteOkfLinksToHref(md, "services/fire", href);
    expect(out).toBe(
      "släng inte i [garbage](/sv/collections/manual/browse/curated/curated/services/garbage.md) " +
        "or [fees](/sv/collections/manual/browse/curated/curated/services/fees.md), see [x](https://x.se)",
    );
  });

  it("preserves a #fragment on the rewritten target", () => {
    const md = "[s](/services/garbage.md#sortering)";
    const out = rewriteOkfLinksToHref(md, "services/fire", href);
    expect(out).toBe(
      "[s](/sv/collections/manual/browse/curated/curated/services/garbage.md#sortering)",
    );
  });

  it("returns the input unchanged when there are no internal links", () => {
    const md = "no links [here](https://x.se) at all";
    expect(rewriteOkfLinksToHref(md, "a/b", href)).toBe(md);
  });
});
