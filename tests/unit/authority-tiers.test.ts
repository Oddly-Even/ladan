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
  it("ranks ascending with contractual_or_legal highest", () => {
    expect(tierRank("unverified")).toBe(1);
    expect(tierRank("contractual_or_legal")).toBe(AUTHORITY_TIERS.length);
    expect(tierRank("contractual_or_legal")).toBeGreaterThan(tierRank("draft"));
  });

  it("compareTier orders by rank", () => {
    expect(compareTier("contractual_or_legal", "draft")).toBeGreaterThan(0);
    expect(compareTier("draft", "contractual_or_legal")).toBeLessThan(0);
    expect(compareTier("reviewed", "reviewed")).toBe(0);
  });

  it("maxTier picks the higher-integrity tier (used for the caller floor raise)", () => {
    expect(maxTier("draft", "contractual_or_legal")).toBe("contractual_or_legal");
    expect(maxTier("approved", "reviewed")).toBe("approved");
    expect(maxTier("unverified", "unverified")).toBe("unverified");
  });

  it("defaults curated to the bottom, everything else to draft", () => {
    expect(defaultTierForSourceKind("curated")).toBe("unverified");
    expect(defaultTierForSourceKind("web")).toBe(DEFAULT_AUTHORITY_TIER);
    expect(defaultTierForSourceKind("push")).toBe("draft");
    expect(defaultTierForSourceKind("dataset")).toBe("draft");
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
    const env = provenanceEnvelope(["contractual_or_legal", "contractual_or_legal", "draft"]);
    expect(env.effectiveIntegrity).toBe("draft");
    expect(env.topTier).toBe("contractual_or_legal");
    expect(env.mixed).toBe(true);
    expect(env.histogram).toEqual({ contractual_or_legal: 2, draft: 1 });
  });

  it("is not mixed when every hit shares one tier", () => {
    const env = provenanceEnvelope(["reviewed", "reviewed"]);
    expect(env.mixed).toBe(false);
    expect(env.effectiveIntegrity).toBe("reviewed");
  });
});

describe("resolveSearchParams authority floor (caller may only raise)", () => {
  const base = { mode: "broad" as const };

  it("uses the operator floor when the caller asks for none", () => {
    const r = resolveSearchParams(base, { authorityFloor: "reviewed" });
    expect(r.authorityFloor).toBe("reviewed");
  });

  it("lets the caller raise the floor", () => {
    const r = resolveSearchParams(
      { ...base, filters: { authority_floor: "contractual_or_legal" } },
      { authorityFloor: "reviewed" },
    );
    expect(r.authorityFloor).toBe("contractual_or_legal");
  });

  it("never lets the caller lower below the operator floor", () => {
    const r = resolveSearchParams(
      { ...base, filters: { authority_floor: "draft" } },
      { authorityFloor: "approved" },
    );
    expect(r.authorityFloor).toBe("approved");
  });

  it("falls back to the caller's floor when the operator set none", () => {
    const r = resolveSearchParams(
      { ...base, filters: { authority_floor: "contractual_or_legal" } },
      {},
    );
    expect(r.authorityFloor).toBe("contractual_or_legal");
  });

  it("passes through noMix from config", () => {
    expect(resolveSearchParams(base, { noMix: true }).noMix).toBe(true);
    expect(resolveSearchParams(base, {}).noMix).toBe(false);
  });
});
