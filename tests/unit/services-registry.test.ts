/**
 * The /services registry projection (Zone 2). Acceptance criteria under test:
 *   - search spans the operator-authored fields AND the declared space names
 *     ("which service reads socialtjänstens yta" is the question it exists for)
 *   - facets are OR-within / AND-across, so picking two spaces widens and
 *     adding a tag narrows
 *   - sorting falls back to name for a stale `?sort=`, and "most questions"
 *     keeps tracking-off rows (null) below real zeroes
 *   - grouping keeps sort order inside a group and never drops a row
 *   - pagination clamps an out-of-range `?page=` onto the last page
 */
import { describe, expect, it } from "vitest";
import {
  groupLabelFor,
  matchesFilters,
  orderByGroup,
  paginate,
  REGISTRY_PAGE_SIZE,
  sortEntries,
  type RegistryEntry,
  type RegistryFilters,
  type RegistryState,
} from "@/app/[locale]/(app)/services/_components/registry";

type Opts = {
  purpose?: string | null;
  audience?: string | null;
  collections?: { id: string; name: string }[];
  channels?: { mode: "direct_mcp" | "managed_integration"; vendor?: string }[];
  tags?: string[];
  queries7d?: number | null;
  updatedAt?: Date;
};

let seq = 0;
function entry(name: string, state: RegistryState, opts: Opts = {}): RegistryEntry {
  const id = `id-${++seq}`;
  return {
    state,
    queries7d: opts.queries7d ?? null,
    tags: (opts.tags ?? []).map((label) => ({
      id: `${id}-${label}`,
      key: label.toLowerCase(),
      label,
      resourceType: "service",
      resourceId: id,
      kind: "user",
      scope: "content",
      createdAt: new Date(0),
    })) as RegistryEntry["tags"],
    overview: {
      detail: {
        id,
        name,
        slug: name.toLowerCase().replace(/\s+/g, "-"),
        purpose: opts.purpose ?? null,
        audience: opts.audience ?? null,
        updatedAt: opts.updatedAt ?? new Date(0),
        collections: (opts.collections ?? []).map((c) => ({
          collectionId: c.id,
          slug: c.id,
          name: c.name,
          contentDefault: false,
        })),
      },
      channels: (opts.channels ?? []).map((c, i) => ({
        id: `${id}-ch-${i}`,
        mode: c.mode,
        channel: c.vendor ? { type: "integration", targetType: c.vendor } : { type: "mcp" },
      })),
      lifecycle: { state },
    },
  } as unknown as RegistryEntry;
}

const NO_FILTERS: RegistryFilters = {
  query: "",
  status: "all",
  collections: [],
  channels: [],
  tags: [],
};
const filters = (patch: Partial<RegistryFilters>): RegistryFilters => ({ ...NO_FILTERS, ...patch });

describe("matchesFilters", () => {
  it("searches name, purpose, audience, space names and tag labels", () => {
    const e = entry("Bygglov", "ready", {
      purpose: "Svarar på frågor om bygglov",
      audience: "Handläggare på bygglov",
      collections: [{ id: "c1", name: "Socialtjänsten" }],
      tags: ["Miljö"],
    });
    for (const q of ["bygglov", "svarar", "handläggare", "socialtjänsten", "miljö"]) {
      expect(matchesFilters(e, filters({ query: q })), q).toBe(true);
    }
    expect(matchesFilters(e, filters({ query: "parkering" }))).toBe(false);
  });

  it("is case-insensitive in Swedish", () => {
    const e = entry("Miljöförvaltningen", "ready");
    expect(matchesFilters(e, filters({ query: "MILJÖFÖRVALTNINGEN" }))).toBe(true);
  });

  it("filters by status exactly", () => {
    const e = entry("A", "draft");
    expect(matchesFilters(e, filters({ status: "draft" }))).toBe(true);
    expect(matchesFilters(e, filters({ status: "ready" }))).toBe(false);
    expect(matchesFilters(e, filters({ status: "all" }))).toBe(true);
  });

  it("ORs within a facet and ANDs across facets", () => {
    const e = entry("A", "ready", {
      collections: [{ id: "c1", name: "Ett" }],
      tags: ["Miljö"],
    });
    // OR within: one of the two selected spaces matches.
    expect(matchesFilters(e, filters({ collections: ["c1", "c2"] }))).toBe(true);
    expect(matchesFilters(e, filters({ collections: ["c2"] }))).toBe(false);
    // AND across: space matches but tag does not.
    expect(matchesFilters(e, filters({ collections: ["c1"], tags: ["bygglov"] }))).toBe(false);
    expect(matchesFilters(e, filters({ collections: ["c1"], tags: ["miljö"] }))).toBe(true);
  });

  it("filters by channel facet value, vendor-derived for integrations", () => {
    const direct = entry("D", "ready", { channels: [{ mode: "direct_mcp" }] });
    const eneo = entry("E", "ready", {
      channels: [{ mode: "managed_integration", vendor: "eneo" }],
    });
    expect(matchesFilters(direct, filters({ channels: ["direct_mcp"] }))).toBe(true);
    expect(matchesFilters(eneo, filters({ channels: ["direct_mcp"] }))).toBe(false);
    expect(matchesFilters(eneo, filters({ channels: ["integration:eneo"] }))).toBe(true);
  });
});

describe("sortEntries", () => {
  it("falls back to name for an unknown sort value", () => {
    const rows = [entry("Bravo", "ready"), entry("Alfa", "ready")];
    expect(sortEntries(rows, "nonsense" as never).map((e) => e.overview.detail.name)).toEqual([
      "Alfa",
      "Bravo",
    ]);
  });

  it("orders by most questions, keeping tracking-off rows below a real zero", () => {
    const rows = [
      entry("Ingen mätning", "ready", { queries7d: null }),
      entry("Noll", "ready", { queries7d: 0 }),
      entry("Många", "ready", { queries7d: 42 }),
    ];
    expect(sortEntries(rows, "queriesDesc").map((e) => e.overview.detail.name)).toEqual([
      "Många",
      "Noll",
      "Ingen mätning",
    ]);
  });

  it("orders by most recently changed", () => {
    const rows = [
      entry("Gammal", "ready", { updatedAt: new Date("2026-01-01") }),
      entry("Ny", "ready", { updatedAt: new Date("2026-08-01") }),
    ];
    expect(sortEntries(rows, "updatedDesc").map((e) => e.overview.detail.name)).toEqual([
      "Ny",
      "Gammal",
    ]);
  });
});

describe("grouping", () => {
  const labels = { status: (s: RegistryState) => `S:${s}`, untagged: "Utan tagg" };

  it("returns null when grouping is off", () => {
    expect(groupLabelFor(entry("A", "ready"), "none", labels)).toBeNull();
  });

  it("groups by status and by first tag alphabetically", () => {
    expect(groupLabelFor(entry("A", "draft"), "status", labels)).toBe("S:draft");
    expect(groupLabelFor(entry("B", "ready", { tags: ["Miljö", "Bygglov"] }), "tag", labels)).toBe(
      "Bygglov",
    );
    expect(groupLabelFor(entry("C", "ready"), "tag", labels)).toBe("Utan tagg");
  });

  it("keeps sort order inside a group and never drops a row", () => {
    const rows = sortEntries(
      [
        entry("Beta", "ready", { tags: ["Miljö"] }),
        entry("Alfa", "ready", { tags: ["Miljö"] }),
        entry("Gamma", "ready", { tags: ["Bygglov"] }),
      ],
      "nameAsc",
    );
    const grouped = orderByGroup(rows, (e) => groupLabelFor(e, "tag", labels));
    expect(grouped).toHaveLength(3);
    expect(grouped.map((e) => e.overview.detail.name)).toEqual(["Gamma", "Alfa", "Beta"]);
  });
});

describe("paginate", () => {
  const rows = Array.from({ length: REGISTRY_PAGE_SIZE * 2 + 3 }, (_, i) => i);

  it("slices the requested page", () => {
    const { page, pageCount, slice } = paginate(rows, 2);
    expect({ page, pageCount }).toEqual({ page: 2, pageCount: 3 });
    expect(slice[0]).toBe(REGISTRY_PAGE_SIZE);
    expect(slice).toHaveLength(REGISTRY_PAGE_SIZE);
  });

  it("clamps an out-of-range page onto the last page instead of rendering nothing", () => {
    const { page, slice } = paginate(rows, 99);
    expect(page).toBe(3);
    expect(slice).toHaveLength(3);
  });

  it("reports one page for an empty result so the control stays hidden", () => {
    expect(paginate([], 1)).toEqual({ page: 1, pageCount: 1, slice: [] });
  });
});
