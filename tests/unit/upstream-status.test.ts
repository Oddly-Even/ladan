/**
 * Upstream probe classification.
 *
 * The distinctions matter more than they look: `tools_detached` and
 * `target_missing` need different copy and different expectations of a re-sync,
 * and `unauthorized` / `unreachable` must never be mistaken for a provisioning
 * fault — the destination might be perfectly fine, we just could not look.
 */
import { describe, expect, it } from "vitest";

import {
  isProvisioningFault,
  needsAttention,
  UPSTREAM_STATES,
} from "@/lib/integrations/upstream-status";
import { connectionFailureProbe, guardProbe, isNotFound } from "@/lib/integrations/probe-errors";
import { IntegrationAuthError, IntegrationUnreachableError } from "@/lib/net/integration-fetch";
import { uniqueServerName, type EneoServerIndex } from "@/lib/eneo/server-registration";

describe("upstream state semantics", () => {
  it("counts only the three provisioning faults as faults", () => {
    const faults = UPSTREAM_STATES.filter(isProvisioningFault);
    expect(faults).toEqual(["target_missing", "tools_detached", "surface_missing"]);
  });

  it("a refused key needs attention but is NOT a provisioning fault", () => {
    // Re-syncing would not fix a bad credential, so it must not be offered as
    // the remedy — but the operator still has to act.
    expect(isProvisioningFault("unauthorized")).toBe(false);
    expect(needsAttention("unauthorized")).toBe(true);
  });

  it("an unreachable host demands nothing — we learned nothing about the target", () => {
    expect(needsAttention("unreachable")).toBe(false);
    expect(needsAttention("unknown")).toBe(false);
    expect(needsAttention("ok")).toBe(false);
  });
});

describe("error classification", () => {
  it("maps the two connection failures and passes anything else through", () => {
    expect(connectionFailureProbe(new IntegrationAuthError("Eneo", "http://x", 401))).toEqual({
      state: "unauthorized",
      detail: null,
    });
    expect(
      connectionFailureProbe(new IntegrationUnreachableError("Eneo", "http://x", "refused")),
    ).toEqual({ state: "unreachable", detail: null });
    expect(connectionFailureProbe(new Error("something else"))).toBeNull();
  });

  it("recognises a 404 by status, not by message", () => {
    expect(isNotFound(Object.assign(new Error("nope"), { status: 404 }))).toBe(true);
    expect(isNotFound(Object.assign(new Error("nope"), { status: 500 }))).toBe(false);
    expect(isNotFound(new Error("404 in the text"))).toBe(false);
  });
});

describe("guardProbe", () => {
  it("returns the probe result untouched on success", async () => {
    await expect(guardProbe(async () => ({ state: "ok", detail: null }))).resolves.toEqual({
      state: "ok",
      detail: null,
    });
  });

  it("folds connection failures into their states", async () => {
    await expect(
      guardProbe(async () => {
        throw new IntegrationAuthError("OpenWebUI", "http://x", 403);
      }),
    ).resolves.toMatchObject({ state: "unauthorized" });
  });

  it("never lets an unexpected throw escape — the page must still render", async () => {
    await expect(
      guardProbe(async () => {
        throw new TypeError("boom");
      }),
    ).resolves.toMatchObject({ state: "unreachable" });
  });
});

describe("uniqueServerName (Eneo's tenant-wide unique name)", () => {
  const index = (servers: { id: string; name: string }[]): EneoServerIndex => ({
    byId: new Map(servers.map((s) => [s.id, s as never])),
    byUrl: new Map(),
  });

  it("passes a free name through untouched", () => {
    expect(uniqueServerName(index([{ id: "a", name: "Ladan · Other" }]), "Ladan · Filanalys")).toBe(
      "Ladan · Filanalys",
    );
  });

  it("suffixes when a SECOND channel of the same service is published", () => {
    // The reported 409: same service, second assistant, same derived name.
    expect(
      uniqueServerName(index([{ id: "a", name: "Ladan · Filanalys" }]), "Ladan · Filanalys"),
    ).toBe("Ladan · Filanalys (2)");
  });

  it("keeps counting past an existing suffix", () => {
    const taken = index([
      { id: "a", name: "Ladan · Filanalys" },
      { id: "b", name: "Ladan · Filanalys (2)" },
    ]);
    expect(uniqueServerName(taken, "Ladan · Filanalys")).toBe("Ladan · Filanalys (3)");
  });

  it("lets the server being UPDATED keep the name it already holds", () => {
    // Without this, re-syncing the second channel renames it onto the first
    // and 409s again — the same bug one step later.
    const taken = index([
      { id: "a", name: "Ladan · Filanalys" },
      { id: "b", name: "Ladan · Filanalys (2)" },
    ]);
    expect(uniqueServerName(taken, "Ladan · Filanalys (2)", "b")).toBe("Ladan · Filanalys (2)");
    // …but it still cannot take a name another server owns.
    expect(uniqueServerName(taken, "Ladan · Filanalys", "b")).toBe("Ladan · Filanalys (2)");
  });

  it("deduplicates against FOREIGN servers too, not just Ladan's", () => {
    const taken = index([{ id: "x", name: "Ladan · Filanalys" }]);
    expect(uniqueServerName(taken, "Ladan · Filanalys")).toBe("Ladan · Filanalys (2)");
  });
});
