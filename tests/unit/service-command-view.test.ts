/**
 * Service command view — the shared projection behind Översikt and /services.
 * Acceptance criteria under test:
 *   - lifecycle grouping + counts, and the fixed group order in `ordered`
 *   - name ordering inside groups; ready ordered by 7-day usage, then name
 *   - attention services are never dropped by the projection (caps are a
 *     UI slice applied AFTER it, and only to non-urgent groups)
 *   - the one row action: viewers never reach the setup builder or an issue
 *     fix link; editors resume drafts and jump to the fix
 */
import { describe, expect, it } from "vitest";
import {
  projectServiceCommandView,
  serviceRowHref,
  type CommandViewService,
} from "@/lib/services/command-view";
import type { ServiceLifecycleState } from "@/lib/services/lifecycle";
import type { ServiceQueryStats } from "@/lib/services/query-stats";

let seq = 0;
function svc(name: string, state: ServiceLifecycleState): CommandViewService {
  return { detail: { id: `id-${++seq}-${name}`, name }, lifecycle: { state } };
}

function stats(entries: Array<[string, number]>): Map<string, ServiceQueryStats> {
  return new Map(entries.map(([id, total7d]) => [id, { total7d, prior7d: 0, zeroHit7d: 0 }]));
}

describe("projectServiceCommandView", () => {
  it("groups by lifecycle with correct counts and fixed group order", () => {
    const view = projectServiceCommandView(
      [
        svc("Redo", "ready"),
        svc("Utkast", "draft"),
        svc("Bygger", "building"),
        svc("Uppdaterar", "updating"),
        svc("Trasig", "attention"),
      ],
      null,
    );
    expect(view.total).toBe(5);
    expect(view.counts).toEqual({ attention: 1, draft: 1, building: 1, updating: 1, ready: 1 });
    expect(view.attention.map((s) => s.detail.name)).toEqual(["Trasig"]);
    expect(view.ongoing.map((s) => s.detail.name)).toEqual(["Utkast", "Bygger", "Uppdaterar"]);
    expect(view.ordered.map((s) => s.detail.name)).toEqual([
      "Trasig",
      "Utkast",
      "Bygger",
      "Uppdaterar",
      "Redo",
    ]);
  });

  it("sorts groups by name and ready by usage descending, then name", () => {
    const a = svc("Avfall", "ready");
    const b = svc("Bygglov", "ready");
    const c = svc("Cykelvägar", "ready");
    const view = projectServiceCommandView([c, a, b], stats([[b.detail.id, 40]]));
    // Bygglov leads on usage; Avfall/Cykelvägar tie at 0 and fall back to name.
    expect(view.ready.map((s) => s.detail.name)).toEqual(["Bygglov", "Avfall", "Cykelvägar"]);

    const drafts = projectServiceCommandView(
      [svc("Östersund", "draft"), svc("Ale", "draft")],
      null,
    );
    expect(drafts.ongoing.map((s) => s.detail.name)).toEqual(["Ale", "Östersund"]);
  });

  it("missing stats (tracking off) sort ready purely by name", () => {
    const view = projectServiceCommandView([svc("B", "ready"), svc("A", "ready")], null);
    expect(view.ready.map((s) => s.detail.name)).toEqual(["A", "B"]);
  });

  it("never drops an attention service, however many there are", () => {
    const many = Array.from({ length: 9 }, (_, i) => svc(`Tjänst ${i}`, "attention"));
    const view = projectServiceCommandView([...many, svc("Redo", "ready")], null);
    expect(view.attention).toHaveLength(9);
    expect(view.counts.attention).toBe(9);
  });
});

describe("serviceRowHref — the one row action", () => {
  const at = (state: ServiceLifecycleState) => ({
    detail: { slug: "medborgarsvar" },
    lifecycle: { state },
  });

  it("viewers always get the read-only service page — never setup or a fix link", () => {
    for (const state of ["draft", "building", "updating", "ready", "attention"] as const) {
      expect(serviceRowHref(at(state), { canEdit: false, issueHref: "/collections/broken" })).toBe(
        "/services/medborgarsvar",
      );
    }
  });

  it("editors resume drafts in the builder and jump to the attention fix", () => {
    expect(serviceRowHref(at("draft"), { canEdit: true })).toBe("/services/medborgarsvar/setup");
    expect(
      serviceRowHref(at("attention"), { canEdit: true, issueHref: "/collections/broken" }),
    ).toBe("/collections/broken");
    // No fix link on the issue → the service page owns the fix.
    expect(serviceRowHref(at("attention"), { canEdit: true, issueHref: null })).toBe(
      "/services/medborgarsvar",
    );
    expect(serviceRowHref(at("ready"), { canEdit: true })).toBe("/services/medborgarsvar");
  });
});
