import { describe, expect, it } from "vitest";

import {
  AUTHORITY_TIERS,
  DEFAULT_AUTHORITY_TIER,
  compareTier,
  defaultTierForSourceKind,
  maxTier,
  provenanceEnvelope,
  tierRank,
} from "@/lib/authority/tiers";
import { resolveSearchParams } from "@/lib/mcp/tools/search-knowledge";

describe("authority tier ladder", () => {
  it("ranks ascending with primary_law highest", () => {
    expect(tierRank("user_generated")).toBe(1);
    expect(tierRank("primary_law")).toBe(AUTHORITY_TIERS.length);
    expect(tierRank("primary_law")).toBeGreaterThan(tierRank("general_web"));
  });

  it("compareTier orders by rank", () => {
    expect(compareTier("primary_law", "general_web")).toBeGreaterThan(0);
    expect(compareTier("general_web", "primary_law")).toBeLessThan(0);
    expect(compareTier("official_site", "official_site")).toBe(0);
  });

  it("maxTier picks the higher-integrity tier (used for the caller floor raise)", () => {
    expect(maxTier("general_web", "primary_law")).toBe("primary_law");
    expect(maxTier("authority_guidance", "official_site")).toBe("authority_guidance");
    expect(maxTier("user_generated", "user_generated")).toBe("user_generated");
  });

  it("defaults curated to the bottom, everything else to general_web", () => {
    expect(defaultTierForSourceKind("curated")).toBe("user_generated");
    expect(defaultTierForSourceKind("web")).toBe(DEFAULT_AUTHORITY_TIER);
    expect(defaultTierForSourceKind("push")).toBe("general_web");
    expect(defaultTierForSourceKind("dataset")).toBe("general_web");
  });
});

describe("provenanceEnvelope (Biba low-water-mark)", () => {
  it("returns null integrity for an empty set", () => {
    const env = provenanceEnvelope([]);
    expect(env.effectiveIntegrity).toBeNull();
    expect(env.topTier).toBeNull();
    expect(env.mixed).toBe(false);
  });

  it("effective integrity is the minimum tier; topTier the maximum", () => {
    const env = provenanceEnvelope(["primary_law", "primary_law", "general_web"]);
    expect(env.effectiveIntegrity).toBe("general_web");
    expect(env.topTier).toBe("primary_law");
    expect(env.mixed).toBe(true);
    expect(env.histogram).toEqual({ primary_law: 2, general_web: 1 });
  });

  it("is not mixed when every hit shares one tier", () => {
    const env = provenanceEnvelope(["official_site", "official_site"]);
    expect(env.mixed).toBe(false);
    expect(env.effectiveIntegrity).toBe("official_site");
  });
});

describe("resolveSearchParams authority floor (caller may only raise)", () => {
  const base = { mode: "broad" as const };

  it("uses the operator floor when the caller asks for none", () => {
    const r = resolveSearchParams(base, { authorityFloor: "official_site" });
    expect(r.authorityFloor).toBe("official_site");
  });

  it("lets the caller raise the floor", () => {
    const r = resolveSearchParams(
      { ...base, filters: { authority_floor: "primary_law" } },
      { authorityFloor: "official_site" },
    );
    expect(r.authorityFloor).toBe("primary_law");
  });

  it("never lets the caller lower below the operator floor", () => {
    const r = resolveSearchParams(
      { ...base, filters: { authority_floor: "general_web" } },
      { authorityFloor: "authority_guidance" },
    );
    expect(r.authorityFloor).toBe("authority_guidance");
  });

  it("falls back to the caller's floor when the operator set none", () => {
    const r = resolveSearchParams({ ...base, filters: { authority_floor: "primary_law" } }, {});
    expect(r.authorityFloor).toBe("primary_law");
  });

  it("passes through noMix from config", () => {
    expect(resolveSearchParams(base, { noMix: true }).noMix).toBe(true);
    expect(resolveSearchParams(base, {}).noMix).toBe(false);
  });
});
