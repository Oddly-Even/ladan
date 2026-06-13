/**
 * Dataset provider wire schemas — the flat create/install shapes enforce
 * per-provider required fields via `refineDatasetProviderFields`, and
 * `buildDatasetProviderConfig` picks exactly the configured provider's fields
 * so cross-provider junk never reaches the stored config blob.
 */
import { describe, expect, it } from "vitest";

import { DatasetSourceCreateSchema } from "@/lib/schemas/data-source";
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

describe("InstallCatalogSourceSchema resolves the provider from the entry", () => {
  it("kolada entry requires the kolada fields", () => {
    const missing = InstallCatalogSourceSchema.safeParse({
      kind: "dataset",
      entryId: "kolada-kpi",
      name: "x",
    });
    expect(issuePaths(missing)).toEqual(
      expect.arrayContaining(["municipalityCodes", "kpiGroupIds"]),
    );
  });

  it("scb entry requires tableIds but not the kolada fields", () => {
    expect(
      issuePaths(
        InstallCatalogSourceSchema.safeParse({
          kind: "dataset",
          entryId: "scb-statistikdatabasen",
          name: "x",
        }),
      ),
    ).toEqual(["tableIds"]);

    expect(
      InstallCatalogSourceSchema.safeParse({
        kind: "dataset",
        entryId: "scb-statistikdatabasen",
        name: "x",
        tableIds: ["TAB1267"],
      }).success,
    ).toBe(true);
  });

  it("socialstyrelsen entry requires subject", () => {
    expect(
      issuePaths(
        InstallCatalogSourceSchema.safeParse({
          kind: "dataset",
          entryId: "socialstyrelsen-statistikdatabasen",
          name: "x",
        }),
      ),
    ).toEqual(["subject"]);
  });

  it("an unknown entryId fails on nothing extra (the command rejects it)", () => {
    const result = InstallCatalogSourceSchema.safeParse({
      kind: "dataset",
      entryId: "nope",
      name: "x",
    });
    expect(result.success).toBe(true);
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

  it("picks only the pxweb fields for pxweb", () => {
    expect(
      buildDatasetProviderConfig("pxweb", {
        tableUrls: ["https://stat.example.se/PXWeb/api/v1/sv/X/T.px"],
        selections: { Region: ["0180"] },
        refreshIntervalMinutes: 60,
      }),
    ).toEqual({
      provider: "pxweb",
      tableUrls: ["https://stat.example.se/PXWeb/api/v1/sv/X/T.px"],
      selections: { Region: ["0180"] },
      refreshIntervalMinutes: 60,
    });
  });

  it("appends storeAs to the blob after the provider parse", () => {
    const cfg = buildDatasetProviderConfig("kolada", {
      municipalityCodes: ["1440"],
      kpiGroupIds: ["G1"],
      storeAs: "parquet",
    });
    expect(cfg.storeAs).toBe("parquet");
    // and it survives even though the provider schema doesn't declare it
    expect(cfg.provider).toBe("kolada");
  });

  it("omits storeAs when not requested (default csv path)", () => {
    const cfg = buildDatasetProviderConfig("kolada", {
      municipalityCodes: ["1440"],
      kpiGroupIds: ["G1"],
    });
    expect("storeAs" in cfg).toBe(false);
  });

  it("rejects when the provider's own schema does", () => {
    expect(() => buildDatasetProviderConfig("scb", { refreshIntervalMinutes: 60 })).toThrow();
  });
});
