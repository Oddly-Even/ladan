"use client";

import { useTranslations } from "next-intl";

import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupCard } from "@/components/ui/radio-group";
import {
  CAPABILITIES,
  isExplicitOnlyCapability,
  type Capability,
} from "@/lib/mcp/tools/capabilities";
import { SelectableList, type SelectableItem } from "@/components/ui/selectable-list";

export type CollectionOption = { id: string; slug: string; name: string };

export type ToolExposure = "flat" | "discovery" | "code";

/**
 * The caller-scope axes on an api_key (collections + capabilities) plus the
 * per-grant tool-exposure mode, shared by the create wizard and the detail
 * editor so both render identically. Empty selection on either narrowing axis
 * means "All" (unrestricted) — those axes only ever narrow. Built on the
 * searchable {@link SelectableList} so the collections picker scales to hundreds
 * of rows. The server-side command + per-request enforcement are the real gate;
 * this is the governance/manual surface.
 */
export function ScopeFields({
  collections,
  selectedCollections,
  onToggleCollection,
  selectedCapabilities,
  onToggleCapability,
  toolExposure,
  onToolExposureChange,
}: {
  collections: CollectionOption[];
  selectedCollections: Set<string>;
  onToggleCollection: (id: string) => void;
  selectedCapabilities: Set<Capability>;
  onToggleCapability: (cap: Capability) => void;
  toolExposure: ToolExposure;
  onToolExposureChange: (value: ToolExposure) => void;
}) {
  const t = useTranslations("ApiKeys.scope");

  const collectionItems: SelectableItem[] = collections.map((c) => ({
    id: c.id,
    label: c.name,
    sublabel: c.slug,
  }));
  // Retrieval bundles in the main picker; the explicit-only control planes
  // (management, openwebui_admin) live in their own admin-warned section —
  // leaving the main picker empty ("All") never grants them.
  const capabilityItems: SelectableItem[] = CAPABILITIES.filter(
    (cap) => !isExplicitOnlyCapability(cap),
  ).map((cap) => ({
    id: cap,
    label: t(`capability.${cap}`),
    sublabel: cap === "file_workbench" ? t("fileWorkbenchHint") : undefined,
  }));
  const privilegedItems: SelectableItem[] = CAPABILITIES.filter(isExplicitOnlyCapability).map(
    (cap) => ({
      id: cap,
      label: t(`capability.${cap}`),
      sublabel: t(`privilegedSublabel.${cap}`),
    }),
  );

  return (
    <>
      <div className="grid gap-2">
        <Label>{t("collectionsLabel")}</Label>
        <p className="text-muted-foreground text-[11px]">
          {selectedCollections.size === 0 ? t("collectionsAllHint") : t("collectionsSomeHint")}
        </p>
        <SelectableList
          items={collectionItems}
          selected={selectedCollections}
          onToggle={onToggleCollection}
          searchPlaceholder={t("collectionsSearchPlaceholder")}
          emptyText={t("noCollections")}
          noMatchText={t("noCollectionMatch")}
          countLabel={(n) => t("collectionsSelected", { count: n })}
        />
      </div>

      <div className="grid gap-2">
        <Label>{t("capabilitiesLabel")}</Label>
        <p className="text-muted-foreground text-[11px]">
          {selectedCapabilities.size === 0 ? t("capabilitiesAllHint") : t("capabilitiesSomeHint")}
        </p>
        <SelectableList
          items={capabilityItems}
          selected={selectedCapabilities as Set<string>}
          onToggle={(id) => onToggleCapability(id as Capability)}
          searchPlaceholder=""
          emptyText=""
          monoSublabel={false}
          // The bundle set is small + fixed — no search box.
          searchThreshold={Number.POSITIVE_INFINITY}
        />
      </div>

      <div className="grid gap-2">
        <Label>{t("privilegedLabel")}</Label>
        <p className="text-warning text-[11px]">{t("privilegedHint")}</p>
        <SelectableList
          items={privilegedItems}
          selected={selectedCapabilities as Set<string>}
          onToggle={(id) => onToggleCapability(id as Capability)}
          searchPlaceholder=""
          emptyText=""
          monoSublabel={false}
          searchThreshold={Number.POSITIVE_INFINITY}
        />
      </div>

      <div className="grid gap-2">
        <Label>{t("exposureLabel")}</Label>
        <p className="text-muted-foreground text-[11px]">{t("exposureHint")}</p>
        <RadioGroup
          value={toolExposure}
          onValueChange={(v) => onToolExposureChange(v as ToolExposure)}
        >
          <RadioGroupCard
            value="flat"
            title={t("exposureFlat")}
            description={t("exposureFlatHelp")}
          />
          <RadioGroupCard
            value="discovery"
            title={t("exposureDiscovery")}
            description={t("exposureDiscoveryHelp")}
          />
          <RadioGroupCard
            value="code"
            title={t("exposureCode")}
            description={t("exposureCodeHelp")}
          />
        </RadioGroup>
      </div>
    </>
  );
}
