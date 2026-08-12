"use client";

import { useTranslations } from "next-intl";

import { Check, TriangleAlert } from "lucide-react";

import { cn } from "@/lib/utils";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { ToggleList, ToggleItem } from "@/components/ui/toggle-list";
import {
  CAPABILITIES,
  CAPABILITY_REQUIRES,
  isExplicitOnlyCapability,
  pruneUnsatisfiedCapabilities,
  type Capability,
} from "@/lib/mcp/tools/capabilities";
import type { ApiKeySurface } from "@/lib/auth/surfaces";
import { SelectableList, type SelectableItem } from "@/components/ui/selectable-list";

// Literal route prefix shown on each surface card (a path token, English-only
// like other endpoint paths — never goes through next-intl).
const SURFACE_PATH: Record<ApiKeySurface, string> = {
  mcp: "/mcp/…",
  rest: "/api/…",
};

export type CollectionOption = {
  id: string;
  slug: string;
  name: string;
  /**
   * Tabular (csv/xlsx) availability for the `tabular` bundle: `ready` = ≥1
   * ingested file is queryable now; `pending` = a dataset source is configured
   * but its first pull hasn't landed a file yet (intent counts — see
   * `listCollectionTabularStates`). Absent = no tabular data or plans for any.
   */
  tabularState?: "pending" | "ready";
};

/**
 * Where the grant's bearer is valid. MCP + REST combine freely. The internal
 * `chat` surface is never offered here.
 */
export function SurfacesField({
  surfaces,
  onChange,
  variant = "list",
}: {
  surfaces: Set<ApiKeySurface>;
  onChange: (next: Set<ApiKeySurface>) => void;
  /**
   * "list" (default) renders a dense ToggleList for the detail editor; "cards"
   * renders two selectable cards for the create wizard, where step 1 needs more
   * visual weight than a couple of checkbox rows.
   */
  variant?: "list" | "cards";
}) {
  const t = useTranslations("ApiKeys.scope");

  function toggle(surface: ApiKeySurface) {
    const next = new Set(surfaces);
    if (next.has(surface)) next.delete(surface);
    else next.add(surface);
    onChange(next);
  }

  return (
    <div className="grid gap-2">
      <Label>{t("surfacesLabel")}</Label>
      <p className="text-muted-foreground text-[11px]">{t("surfacesHint")}</p>
      {variant === "cards" ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {(["mcp", "rest"] as const).map((surface) => {
            const on = surfaces.has(surface);
            return (
              <label
                key={surface}
                className={cn(
                  "flex cursor-pointer gap-3 rounded-lg border p-3.5 transition-colors",
                  on
                    ? "border-brand-ring bg-brand-muted/40"
                    : "border-border hover:border-border-strong hover:bg-surface-2",
                )}
              >
                <Checkbox
                  checked={on}
                  onCheckedChange={() => toggle(surface)}
                  className="mt-0.5"
                  aria-label={t(`surface.${surface}`)}
                />
                <span className="grid min-w-0 gap-1">
                  <span className="text-foreground flex items-center gap-1.5 text-sm font-medium">
                    {t(`surface.${surface}`)}
                    {/* Literal route hint (a path token, not translatable chrome). */}
                    <span className="bg-brand-muted text-brand-strong rounded px-1.5 py-0.5 font-mono text-[11px]">
                      {SURFACE_PATH[surface]}
                    </span>
                    {on ? <Check className="text-brand ml-auto size-3.5" aria-hidden /> : null}
                  </span>
                  <span className="text-muted-foreground text-[12px] leading-5">
                    {t(`surfaceHelp.${surface}`)}
                  </span>
                </span>
              </label>
            );
          })}
        </div>
      ) : (
        <ToggleList>
          {(["mcp", "rest"] as const).map((surface) => (
            <ToggleItem
              key={surface}
              checked={surfaces.has(surface)}
              onCheckedChange={() => toggle(surface)}
              title={t(`surface.${surface}`)}
              description={t(`surfaceHelp.${surface}`)}
            />
          ))}
        </ToggleList>
      )}
    </div>
  );
}

/**
 * The caller-scope axes on an api_key (collections + capabilities), shared by
 * the create wizard and the detail editor so both render identically. Empty
 * selection on either narrowing axis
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
}: {
  collections: CollectionOption[];
  selectedCollections: Set<string>;
  onToggleCollection: (id: string) => void;
  selectedCapabilities: Set<Capability>;
  /** Must be a pure membership flip (both consumers use functional set updates) — the dependency pruning below issues extra flips. */
  onToggleCapability: (cap: Capability) => void;
}) {
  const t = useTranslations("ApiKeys.scope");

  const collectionItems: SelectableItem[] = collections.map((c) => ({
    id: c.id,
    label: c.name,
    sublabel: c.slug,
    // Flag structured-data collections so the operator recognizes at pick time
    // that the data is reached via the Dataset capability, not text search.
    badge: c.tabularState
      ? t(c.tabularState === "ready" ? "datasetBadge" : "datasetBadgePending")
      : undefined,
  }));
  // Retrieval bundles in the main picker; the explicit-only control planes
  // (management, openwebui_admin) live in their own admin-warned section —
  // leaving the main picker empty ("All") never grants them.
  // Dependent bundles (CAPABILITY_REQUIRES, ANY-OF) can't be checked until a
  // prerequisite is — render them disabled with a "requires …" hint. This
  // applies from the empty ("All") state too: checking a dependent first
  // would create an invalid single-bundle scope.
  // Cluster a dependent with ALL the bundles that can unlock it: every
  // capability that is a prerequisite of (or is itself) a dependent shares the
  // dependent's cluster key, and contiguous cluster members render inside one
  // bordered box. Derived from the graph, so a new dependency groups itself.
  const clusterOf = new Map<Capability, string>();
  for (const [dependent, requiresAnyOf] of Object.entries(CAPABILITY_REQUIRES) as [
    Capability,
    readonly Capability[],
  ][]) {
    for (const prerequisite of requiresAnyOf) clusterOf.set(prerequisite, dependent);
    clusterOf.set(dependent, dependent);
  }

  // Whether the grant's collection scope (empty selection = all collections)
  // holds — or is about to hold — tabular data for the `tabular` bundle to
  // query. Rendered as an always-present sublabel whose text swaps — the row
  // never appears or disappears, only the message changes as collections are
  // toggled. `pending` (dataset source configured, first pull not landed)
  // counts as in-scope: the wizard is typically opened right after installing
  // a dataset source, before its async pull completes.
  const scopedCollections =
    selectedCollections.size === 0
      ? collections
      : collections.filter((c) => selectedCollections.has(c.id));
  const tabularReadyInScope = scopedCollections.some((c) => c.tabularState === "ready");
  const tabularInScope =
    tabularReadyInScope || scopedCollections.some((c) => c.tabularState === "pending");

  // Empty capabilities = "All" (Dataset included), so the nudge only fires once
  // the operator has narrowed the set and left Dataset out — otherwise the
  // tabular files in scope are unreachable. A nudge, not a hard gate: a mixed
  // collection may legitimately be scoped to search over its prose only.
  const datasetCapabilityMissing =
    tabularInScope && selectedCapabilities.size > 0 && !selectedCapabilities.has("tabular");

  const capabilityItems: SelectableItem[] = CAPABILITIES.filter(
    (cap) => !isExplicitOnlyCapability(cap),
  ).map((cap) => {
    const requiresAnyOf = CAPABILITY_REQUIRES[cap];
    const unsatisfied =
      requiresAnyOf !== undefined && !requiresAnyOf.some((r) => selectedCapabilities.has(r));
    return {
      id: cap,
      label: t(`capability.${cap}`),
      // The dependency hint is permanent (not only-when-unsatisfied): it
      // explains the cluster box, and toggling prerequisites must not make
      // the row's height jump.
      sublabel:
        requiresAnyOf !== undefined
          ? t(`capabilityRequires.${cap}`)
          : cap === "file_workbench"
            ? t("fileWorkbenchHint")
            : cap === "tabular"
              ? // Three-message machine: with tabular in scope and the default
                // empty ("All") selection, say out loud that Dataset is already
                // included — the silence here is what made operators think the
                // grant couldn't reach their dataset. Narrowed sets get the
                // availability hint; no tabular in scope keeps the neutral text.
                t(
                  !tabularInScope
                    ? "tabularHintNoFiles"
                    : selectedCapabilities.size === 0
                      ? tabularReadyInScope
                        ? "tabularIncludedReady"
                        : "tabularIncludedPending"
                      : tabularReadyInScope
                        ? "tabularHintHasFiles"
                        : "tabularHintPending",
                )
              : undefined,
      disabled: unsatisfied && !selectedCapabilities.has(cap),
      // The dependent indents within the cluster box — any box member unlocks
      // it, so the nesting belongs to the box, not the row above.
      indent: requiresAnyOf !== undefined,
      group: clusterOf.get(cap),
    };
  });
  const privilegedCaps = CAPABILITIES.filter(isExplicitOnlyCapability);

  // Toggle, then prune: unchecking the last prerequisite of a checked
  // dependent unchecks the dependent too, so the selection can never persist
  // a set that write-time validation would reject.
  function handleToggleCapability(cap: Capability) {
    onToggleCapability(cap);
    const next = new Set(selectedCapabilities);
    if (next.has(cap)) next.delete(cap);
    else next.add(cap);
    const pruned = new Set(pruneUnsatisfiedCapabilities([...next]));
    for (const c of next) if (!pruned.has(c)) onToggleCapability(c);
  }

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
        {datasetCapabilityMissing ? (
          <Alert className="text-warning border-warning/40 flex items-center justify-between gap-3">
            <AlertDescription className="text-warning/90 text-[11px] leading-snug">
              {t(tabularReadyInScope ? "tabularMissingWarning" : "tabularMissingWarningPending")}
            </AlertDescription>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="text-foreground h-7 shrink-0 text-[11px]"
              onClick={() => handleToggleCapability("tabular")}
            >
              {t("tabularMissingAddAction")}
            </Button>
          </Alert>
        ) : null}
        <SelectableList
          items={capabilityItems}
          selected={selectedCapabilities as Set<string>}
          onToggle={(id) => handleToggleCapability(id as Capability)}
          searchPlaceholder=""
          emptyText=""
          monoSublabel={false}
          // The bundle set is small + fixed — no search box.
          searchThreshold={Number.POSITIVE_INFINITY}
        />
      </div>

      {/* Privileged (control-plane) bundles: a plain section label, a danger
          Callout that warns these grant admin power, then the toggles in a
          plain ToggleList below — so admin-granting reads as a deliberate,
          weighty choice without dressing the rows up as another card list. */}
      <div className="grid gap-2">
        <Label>{t("privilegedLabel")}</Label>
        <Callout variant="danger" icon={<TriangleAlert />} title={t("privilegedDanger")}>
          {t("privilegedHint")}
        </Callout>
        <ToggleList>
          {privilegedCaps.map((cap) => (
            <ToggleItem
              key={cap}
              checked={selectedCapabilities.has(cap)}
              onCheckedChange={() => onToggleCapability(cap)}
              title={t(`capability.${cap}`)}
              description={t(`privilegedSublabel.${cap}`)}
            />
          ))}
        </ToggleList>
      </div>
    </>
  );
}
