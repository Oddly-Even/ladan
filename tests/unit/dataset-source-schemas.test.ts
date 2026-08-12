/**
 * Dataset provider wire schemas — the flat create/install shapes enforce
 * per-provider required fields via `refineDatasetProviderFields`, and
 * `buildDatasetProviderConfig` picks exactly the configured provider's fields
 * so cross-provider junk never reaches the stored config blob.
 */
import { describe, expect, it } from "vitest";

import { assertDatasetProviderFields, DatasetSourceCreateSchema } from "@/lib/schemas/data-source";
import { InstallCatalogSourceSchema } from "@/lib/schemas/source-catalog";
import { buildDatasetProviderConfig } from "@/lib/source-catalog/providers/config";

const issuePaths = (result: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) =>
  result.success ? [] : (result.error?.issues ?? []).map((i) => i.path.join("."));

describe("DatasetSourceCreateSchema per-provider requirements", () => {
  it("kolada requires municipalityCodes + kpiGroupIds", () => {
    const missing = DatasetSourceCreateSchema.safeParse({
      kind: "dataset",
      name: "x",
      provider: "kolada",
    });
    expect(issuePaths(missing)).toEqual(
      expect.arrayContaining(["municipalityCodes", "kpiGroupIds"]),
    );

    expect(
      DatasetSourceCreateSchema.safeParse({
        kind: "dataset",
        name: "x",
        provider: "kolada",
        municipalityCodes: ["1440"],
        kpiGroupIds: ["G1"],
      }).success,
    ).toBe(true);
  });

  it("scb requires tableIds; municipalityCodes stays optional", () => {
    expect(
      issuePaths(
        DatasetSourceCreateSchema.safeParse({ kind: "dataset", name: "x", provider: "scb" }),
      ),
    ).toEqual(["tableIds"]);

    expect(
      DatasetSourceCreateSchema.safeParse({
        kind: "dataset",
        name: "x",
        provider: "scb",
        tableIds: ["TAB1267"],
      }).success,
    ).toBe(true);
  });

  it("socialstyrelsen requires subject; filters stays optional", () => {
    expect(
      issuePaths(
        DatasetSourceCreateSchema.safeParse({
          kind: "dataset",
          name: "x",
          provider: "socialstyrelsen",
        }),
      ),
    ).toEqual(["subject"]);

    expect(
      DatasetSourceCreateSchema.safeParse({
        kind: "dataset",
        name: "x",
        provider: "socialstyrelsen",
        subject: "amning",
        filters: { region: [0, 1] },
      }).success,
    ).toBe(true);
  });
});

describe("InstallCatalogSourceSchema", () => {
  it("enforces only the kind-structural fields", () => {
    // The provider is a property of the catalog entry, and the catalog lives in
    // `catalog_entry` (a bundle can add entries), so the wire schema cannot
    // resolve it — `assertDatasetProviderFields` runs in the install command
    // once the row is loaded. Below: entryId + name are still required here.
    expect(
      issuePaths(InstallCatalogSourceSchema.safeParse({ kind: "dataset", name: "x" })),
    ).toEqual(["entryId"]);
    expect(
      issuePaths(InstallCatalogSourceSchema.safeParse({ kind: "dataset", entryId: "kolada-kpi" })),
    ).toEqual(["name"]);
    expect(
      InstallCatalogSourceSchema.safeParse({ kind: "dataset", entryId: "kolada-kpi", name: "x" })
        .success,
    ).toBe(true);
  });
});

describe("assertDatasetProviderFields (post-lookup, per-provider)", () => {
  const paths = (provider: string, input: Record<string, unknown>) => {
    try {
      assertDatasetProviderFields(provider, input);
      return [];
    } catch (err) {
      return (err as { issues: { path: PropertyKey[] }[] }).issues.map((i) => i.path.join("."));
    }
  };

  it("kolada requires municipalityCodes + kpiGroupIds", () => {
    expect(paths("kolada", {})).toEqual(
      expect.arrayContaining(["municipalityCodes", "kpiGroupIds"]),
    );
    expect(paths("kolada", { municipalityCodes: ["1440"], kpiGroupIds: ["G1"] })).toEqual([]);
  });

  it("scb requires tableIds but not the kolada fields", () => {
    expect(paths("scb", {})).toEqual(["tableIds"]);
    expect(paths("scb", { tableIds: ["TAB1267"] })).toEqual([]);
  });

  it("socialstyrelsen requires subject", () => {
    expect(paths("socialstyrelsen", {})).toEqual(["subject"]);
    expect(paths("socialstyrelsen", { subject: "amning" })).toEqual([]);
  });
});

describe("buildDatasetProviderConfig", () => {
  const everything = {
    catalogEntryId: "entry",
    municipalityCodes: ["1440"],
    kpiGroupIds: ["G1"],
    tableIds: ["TAB1267"],
    subject: "amning",
    filters: { region: [1] },
    refreshIntervalMinutes: 60,
  };

  it("picks only the kolada fields for kolada", () => {
    expect(buildDatasetProviderConfig("kolada", everything)).toEqual({
      provider: "kolada",
      catalogEntryId: "entry",
      municipalityCodes: ["1440"],
      kpiGroupIds: ["G1"],
      refreshIntervalMinutes: 60,
    });
  });

  it("picks only the scb fields for scb", () => {
    expect(buildDatasetProviderConfig("scb", everything)).toEqual({
      provider: "scb",
      catalogEntryId: "entry",
      tableIds: ["TAB1267"],
      municipalityCodes: ["1440"],
      refreshIntervalMinutes: 60,
    });
  });

  it("picks only the socialstyrelsen fields and defaults the cadence", () => {
    expect(
      buildDatasetProviderConfig("socialstyrelsen", {
        subject: "amning",
        filters: { region: [1] },
      }),
    ).toEqual({
      provider: "socialstyrelsen",
      subject: "amning",
      filters: { region: [1] },
      refreshIntervalMinutes: 24 * 60,
    });
  });

  it("rejects when the provider's own schema does", () => {
    expect(() => buildDatasetProviderConfig("scb", { refreshIntervalMinutes: 60 })).toThrow();
  });
});
