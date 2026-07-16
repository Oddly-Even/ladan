/**
 * Service-candidate projection — the pure grouping behind /services (Stage 1).
 * A candidate is a grant something actually serves (binding, enabled chat
 * endpoint, or live direct-MCP use); never-used headless grants are technical
 * access; unrestricted and drifted candidates carry review flags.
 */
import { describe, expect, it } from "vitest";

import {
  projectServiceCandidates,
  type CandidateGrantInput,
  type CandidateProjectionInputs,
} from "@/lib/services/candidates";
import type { GrantDeliveryStatus } from "@/lib/chain/delivery-status";

const COLLECTIONS = [
  { id: "col-1", slug: "kolada", name: "Kolada" },
  { id: "col-2", slug: "utvecklardocs", name: "Utvecklardocs" },
];

const CONNECTIONS = [
  {
    connectionId: "conn-eneo",
    vendorKey: "eneo",
    vendorLabel: "Eneo",
    connectionLabel: "Kommunhub",
    hubHref: "/integrations/eneo",
  },
];

function grant(overrides: Partial<CandidateGrantInput> & { id: string }): CandidateGrantInput {
  return {
    name: overrides.id,
    groupLabel: null,
    lastUsedAt: null,
    collectionIds: [],
    ...overrides,
  };
}

function status(
  overrides: Partial<GrantDeliveryStatus> & { apiKeyId: string },
): GrantDeliveryStatus {
  return {
    name: overrides.apiKeyId,
    state: "waiting",
    deliveries: [],
    unrestricted: false,
    ...overrides,
  };
}

function project(
  grants: CandidateGrantInput[],
  statuses: GrantDeliveryStatus[],
  extra?: Partial<CandidateProjectionInputs>,
) {
  return projectServiceCandidates({
    grants,
    statuses,
    collections: COLLECTIONS,
    connections: CONNECTIONS,
    ...extra,
  });
}

describe("projectServiceCandidates", () => {
  it("turns a bound grant into an integration candidate with resolved knowledge", () => {
    const { candidates, technicalAccess } = project(
      [grant({ id: "g1", name: "Kolada-assistenten", collectionIds: ["col-1"] })],
      [
        status({
          apiKeyId: "g1",
          state: "active",
          deliveries: [
            {
              kind: "integration",
              targetType: "eneo",
              connectionId: "conn-eneo",
              targetRef: "space-1",
            },
          ],
        }),
      ],
    );

    expect(technicalAccess).toHaveLength(0);
    expect(candidates).toHaveLength(1);
    const c = candidates[0]!;
    expect(c.name).toBe("Kolada-assistenten");
    expect(c.state).toBe("active");
    expect(c.channels).toEqual([
      {
        type: "integration",
        targetType: "eneo",
        vendorLabel: "Eneo",
        connectionLabel: "Kommunhub",
        hubHref: "/integrations/eneo",
      },
    ]);
    expect(c.collections).toEqual([{ id: "col-1", slug: "kolada", name: "Kolada" }]);
    expect(c.needsReview).toEqual([]);
  });

  it("turns a chat-endpoint grant into a chat candidate", () => {
    const { candidates } = project(
      [grant({ id: "g2", collectionIds: ["col-2"] })],
      [
        status({
          apiKeyId: "g2",
          state: "active",
          deliveries: [{ kind: "chat", endpointId: "ep-1", slug: "fraga", name: "Fråga kommunen" }],
        }),
      ],
    );

    expect(candidates).toHaveLength(1);
    expect(candidates[0]!.channels).toEqual([
      {
        type: "chat",
        endpointId: "ep-1",
        slug: "fraga",
        name: "Fråga kommunen",
      },
    ]);
  });

  it("lists a never-used headless grant as technical access, not a candidate", () => {
    const { candidates, technicalAccess } = project(
      [grant({ id: "flow", name: "Flow" })],
      [status({ apiKeyId: "flow", state: "waiting" })],
    );

    expect(candidates).toHaveLength(0);
    expect(technicalAccess).toEqual([
      { apiKeyId: "flow", name: "Flow", groupLabel: null, everUsed: false },
    ]);
  });

  it("treats a used headless grant as a direct-MCP candidate", () => {
    const { candidates, technicalAccess } = project(
      [grant({ id: "g3", lastUsedAt: new Date("2026-07-01T00:00:00Z"), collectionIds: ["col-1"] })],
      [status({ apiKeyId: "g3", state: "waiting" })],
    );

    expect(technicalAccess).toHaveLength(0);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]!.channels).toEqual([{ type: "mcp" }]);
  });

  it("flags unrestricted grants for review instead of expanding their knowledge", () => {
    const { candidates } = project(
      [grant({ id: "g4" })],
      [
        status({
          apiKeyId: "g4",
          state: "active",
          unrestricted: true,
          deliveries: [
            {
              kind: "integration",
              targetType: "eneo",
              connectionId: "conn-eneo",
              targetRef: "space-1",
            },
          ],
        }),
      ],
    );

    const c = candidates[0]!;
    expect(c.unrestricted).toBe(true);
    expect(c.collections).toEqual([]);
    expect(c.needsReview).toContain("unrestrictedGrant");
  });

  it("flags out-of-sync candidates for review", () => {
    const { candidates } = project(
      [grant({ id: "g5", collectionIds: ["col-1"] })],
      [
        status({
          apiKeyId: "g5",
          state: "outOfSync",
          deliveries: [
            {
              kind: "integration",
              targetType: "eneo",
              connectionId: "conn-eneo",
              targetRef: "space-1",
            },
          ],
        }),
      ],
    );

    expect(candidates[0]!.needsReview).toEqual(["outOfSync"]);
  });

  it("falls back to the target type when the paired connection is gone", () => {
    const { candidates } = project(
      [grant({ id: "g6", collectionIds: ["col-1"] })],
      [
        status({
          apiKeyId: "g6",
          state: "active",
          deliveries: [
            {
              kind: "integration",
              targetType: "openwebui",
              connectionId: "conn-missing",
              targetRef: "model-1",
            },
          ],
        }),
      ],
    );

    expect(candidates[0]!.channels).toEqual([
      {
        type: "integration",
        targetType: "openwebui",
        vendorLabel: "openwebui",
        connectionLabel: null,
        hubHref: null,
      },
    ]);
  });

  it("drops ceiling ids whose collection no longer exists", () => {
    const { candidates } = project(
      [grant({ id: "g7", collectionIds: ["col-1", "col-gone"] })],
      [
        status({
          apiKeyId: "g7",
          state: "active",
          deliveries: [{ kind: "chat", endpointId: "ep-1", slug: "s", name: "n" }],
        }),
      ],
    );

    expect(candidates[0]!.collections.map((c) => c.id)).toEqual(["col-1"]);
  });

  it("excludes adopted grants from both lists", () => {
    const { candidates, technicalAccess } = project(
      [grant({ id: "g8", collectionIds: ["col-1"] }), grant({ id: "g9" })],
      [
        status({
          apiKeyId: "g8",
          state: "active",
          deliveries: [{ kind: "chat", endpointId: "ep-1", slug: "s", name: "n" }],
        }),
        status({ apiKeyId: "g9", state: "waiting" }),
      ],
      { adoptedGrantIds: ["g8", "g9"] },
    );
    expect(candidates).toHaveLength(0);
    expect(technicalAccess).toHaveLength(0);
  });

  it("ignores statuses whose grant is not in the input set", () => {
    const { candidates, technicalAccess } = project([], [status({ apiKeyId: "ghost" })]);
    expect(candidates).toHaveLength(0);
    expect(technicalAccess).toHaveLength(0);
  });
});
