/**
 * OKF concept-id rules: a concept id is a bundle path minus `.md`, and doubles
 * as a filesystem path inside an exported bundle — so the validator rejects
 * reserved OKF filenames, traversal (zip-slip), the `.md` suffix, and control
 * characters, on top of the generic path-segment rules.
 */
import { describe, expect, it } from "vitest";

import {
  bundlePathForConceptId,
  conceptIdFromBundlePath,
  isReservedBundleFile,
  isValidConceptId,
  validateConceptId,
} from "@/lib/curated/concept-id";

describe("validateConceptId", () => {
  it("accepts a nested id and splits dir/leaf", () => {
    const parts = validateConceptId("services/permits/building");
    expect(parts.segments).toEqual(["services", "permits", "building"]);
    expect(parts.dir).toEqual(["services", "permits"]);
    expect(parts.leaf).toBe("building");
  });

  it("accepts a root-level id (empty dir)", () => {
    const parts = validateConceptId("contact");
    expect(parts.dir).toEqual([]);
    expect(parts.leaf).toBe("contact");
  });

  it.each([
    ["empty string", ""],
    ["reserved leaf index", "services/index"],
    ["reserved leaf log", "log"],
    ["dot-dot traversal", "../etc"],
    ["dot-dot mid-path", "a/../b"],
    ["dot segment", "a/./b"],
    ["leading slash", "/services/x"],
    ["backslash", "services\\x"],
    ["md suffix", "services/x.md"],
    ["trailing slash", "services/"],
    ["double slash", "a//b"],
  ])("rejects %s", (_label, input) => {
    expect(() => validateConceptId(input)).toThrow();
    expect(isValidConceptId(input)).toBe(false);
  });

  it("rejects control characters", () => {
    expect(() => validateConceptId("a/\x1fb")).toThrow();
  });
});

describe("bundle path <-> concept id", () => {
  it("round-trips a nested id", () => {
    const id = "services/permits/building";
    expect(bundlePathForConceptId(id)).toBe("services/permits/building.md");
    expect(conceptIdFromBundlePath("services/permits/building.md")).toBe(id);
  });

  it("strips a leading ./ from bundle paths", () => {
    expect(conceptIdFromBundlePath("./contact.md")).toBe("contact");
  });

  it("rejects a non-.md bundle file", () => {
    expect(() => conceptIdFromBundlePath("services/data.csv")).toThrow();
  });

  it("flags reserved bundle files at any level", () => {
    expect(isReservedBundleFile("index.md")).toBe(true);
    expect(isReservedBundleFile("services/log.md")).toBe(true);
    expect(isReservedBundleFile("services/building.md")).toBe(false);
  });
});
