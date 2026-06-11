/**
 * Unit coverage for the `?tools=` exposure param: parsing/validation and the
 * canonical cache-key form the route's session map uses. Pure functions — the
 * DB-backed resolver is covered by the integration lane.
 */
import { describe, expect, it } from "vitest";
import { exposureCacheKey, parseToolsParam } from "@/lib/mcp/exposure";

describe("parseToolsParam", () => {
  it("absent param means server default", () => {
    expect(parseToolsParam(null)).toEqual({ ok: true, modes: null });
  });

  it("parses single modes", () => {
    expect(parseToolsParam("flat")).toEqual({ ok: true, modes: ["flat"] });
    expect(parseToolsParam("discovery")).toEqual({ ok: true, modes: ["discovery"] });
    expect(parseToolsParam("code")).toEqual({ ok: true, modes: ["code"] });
  });

  it("parses combos and canonicalizes order", () => {
    expect(parseToolsParam("code,flat")).toEqual({ ok: true, modes: ["flat", "code"] });
    expect(parseToolsParam("code,discovery")).toEqual({ ok: true, modes: ["discovery", "code"] });
  });

  it("tolerates duplicates and whitespace", () => {
    expect(parseToolsParam("code, code")).toEqual({ ok: true, modes: ["code"] });
    expect(parseToolsParam(" flat , code ")).toEqual({ ok: true, modes: ["flat", "code"] });
  });

  it("rejects empty values", () => {
    expect(parseToolsParam("").ok).toBe(false);
    expect(parseToolsParam(" , ").ok).toBe(false);
  });

  it("rejects unknown tokens and wrong casing", () => {
    expect(parseToolsParam("bogus").ok).toBe(false);
    expect(parseToolsParam("Code").ok).toBe(false);
    expect(parseToolsParam("flat,bogus").ok).toBe(false);
  });

  it("rejects flat+discovery", () => {
    const res = parseToolsParam("flat,discovery");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toContain("mutually exclusive");
  });
});

describe("exposureCacheKey", () => {
  it("is empty for the server default", () => {
    expect(exposureCacheKey(null)).toBe("");
  });

  it("is the canonical comma-joined form regardless of input order", () => {
    expect(exposureCacheKey(["code", "flat"])).toBe("flat,code");
    expect(exposureCacheKey(["discovery"])).toBe("discovery");
    expect(exposureCacheKey(["code", "discovery"])).toBe("discovery,code");
  });
});
