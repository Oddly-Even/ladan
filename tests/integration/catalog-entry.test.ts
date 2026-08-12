/**
 * `catalog_entry` — the externalized source catalog. Two guarantees:
 *
 *  1. the DB readers project rows back to exactly the `CatalogEntry` shapes the
 *     in-repo arrays declare (so flipping the readers changed nothing visible), and
 *  2. `syncBuiltinCatalogEntries` keeps the table converged on the arrays, which
 *     is what lets the repo stay the source of truth for builtin content while
 *     bundles own rows of their own.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { db } from "@/lib/db/client";
import { catalogEntry } from "@/lib/db/schema";
import { SOURCE_CATALOG } from "@/lib/source-catalog";
import {
  listCatalogEntries,
  listFeedTemplates,
  loadCatalogEntries,
  loadCatalogEntry,
} from "@/lib/source-catalog/store";
import { entryToRow, syncBuiltinCatalogEntries } from "@/lib/source-catalog/sync";
import { closeQueueConnections } from "@/lib/queue/queues";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  // Start from a pristine catalog. `syncBuiltinCatalogEntries` deliberately
  // leaves bundle-CLAIMED rows alone (an install is an ownership transfer), so
  // a sync alone cannot undo a claim another test file made on the shared
  // worker database — bundle-lifecycle.test.ts claims `riksdagen-sfs`.
  await db.delete(catalogEntry);
  await syncBuiltinCatalogEntries(db);
});

describe("catalog_entry readers", () => {
  it("projects rows back to the builtin entries, in authoring order", async () => {
    const entries = await listCatalogEntries();
    expect(entries).toEqual(SOURCE_CATALOG.map((e) => ({ ...e, sectors: [...e.sectors] })));
  });

  it("filters by kind and sector", async () => {
    const feeds = await listCatalogEntries({ kind: "feed" });
    const crawls = await listCatalogEntries({ kind: "crawl" });
    const datasets = await listCatalogEntries({ kind: "dataset" });
    expect(feeds.length).toBeGreaterThan(0);
    expect(crawls.length).toBeGreaterThan(0);
    expect(datasets.length).toBeGreaterThan(0);
    expect(feeds.length + crawls.length + datasets.length).toBe(SOURCE_CATALOG.length);

    const bygg = await listCatalogEntries({ sector: "bygg" });
    expect(bygg.length).toBeGreaterThan(0);
    for (const e of bygg) expect(e.sectors).toContain("bygg");

    const utbildningCrawls = await listCatalogEntries({ kind: "crawl", sector: "utbildning" });
    for (const e of utbildningCrawls) {
      expect(e.kind).toBe("crawl");
      expect(e.sectors).toContain("utbildning");
    }
  });

  it("loads one entry by id, and several at once", async () => {
    const one = await loadCatalogEntry("boverket-pbl-kunskapsbanken");
    expect(one).toMatchObject({ kind: "crawl", provider: "Boverket", crawlScope: "path_prefix" });
    expect(await loadCatalogEntry("nope")).toBeNull();

    const many = await loadCatalogEntries(["riksdagen-sfs", "kolada-kpi", "nope"]);
    expect([...many.keys()].sort()).toEqual(["kolada-kpi", "riksdagen-sfs"]);
    expect(many.get("kolada-kpi")).toMatchObject({ kind: "dataset", providerId: "kolada" });
  });

  it("keeps the legacy FeedTemplate projection wire-compatible", async () => {
    const templates = await listFeedTemplates();
    expect(templates.length).toBe((await listCatalogEntries({ kind: "feed" })).length);
    for (const t of templates) {
      expect(Object.keys(t).sort()).toEqual(["description", "feedUrl", "id", "label", "provider"]);
    }
  });
});

describe("syncBuiltinCatalogEntries", () => {
  it("is idempotent", async () => {
    const first = await listCatalogEntries();
    const result = await syncBuiltinCatalogEntries(db);
    expect(result).toEqual({ upserted: SOURCE_CATALOG.length, removed: 0 });
    expect(await listCatalogEntries()).toEqual(first);
  });

  it("restores an edited builtin row (the repo is the source of truth)", async () => {
    await db.delete(catalogEntry);
    await db
      .insert(catalogEntry)
      .values(
        entryToRow({ ...SOURCE_CATALOG[0]!, label: "Nedskräpad etikett", description: "drift" }, 0),
      );
    const drifted = await loadCatalogEntry(SOURCE_CATALOG[0]!.id);
    expect(drifted?.label).toBe("Nedskräpad etikett");

    await syncBuiltinCatalogEntries(db);
    expect((await loadCatalogEntry(SOURCE_CATALOG[0]!.id))?.label).toBe(SOURCE_CATALOG[0]!.label);
  });

  it("retires a row whose id no longer exists upstream", async () => {
    await db.insert(catalogEntry).values(
      entryToRow(
        {
          id: "retired-upstream",
          kind: "feed",
          provider: "Ghost",
          label: "Ghost",
          description: "no longer in the arrays",
          sectors: ["nationell"],
          feedUrl: "https://example.test/feed.xml",
        },
        999,
      ),
    );
    const result = await syncBuiltinCatalogEntries(db);
    expect(result.removed).toBe(1);
    expect(await loadCatalogEntry("retired-upstream")).toBeNull();
  });
});
