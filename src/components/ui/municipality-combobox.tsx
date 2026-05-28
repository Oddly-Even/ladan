"use client";

/**
 * Shared muni picker — used by every UI site that needs an operator to
 * pick a Swedish municipality (the source-add form, the MCP template
 * config flows). Backed by the static SKL registry shipped at
 * `data/swedish-municipalities.json`.
 *
 * The component is "string in, string out": parents store the bare muni
 * name (so template parameter shapes stay simple strings), and we look
 * the name up against the registry to back-resolve to a full row for the
 * Combobox's selected-value tracking. Free-text fallback works too —
 * if the registry doesn't know the name, the input still shows it and
 * `onChange` still fires.
 */
import { useMemo, useState } from "react";
import { MapPin } from "lucide-react";
import {
  allMunicipalities,
  isRegistryEmpty,
  preferredPortalFor,
  type MunicipalityClient,
} from "@/lib/crawler/open-eplatform/municipalities.client";
import { Button } from "@/components/ui/button";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
  useComboboxAnchor,
} from "@/components/ui/combobox";
import { cn } from "@/lib/utils";

function muniKey(m: MunicipalityClient): string {
  return m.orgNumber ?? m.name;
}

function municipalityDisplayName(m: MunicipalityClient): string {
  if (/\b(kommun|stad|region)\b/i.test(m.name)) return m.name;
  return `${m.name} kommun`;
}

function normalizeMunicipalitySearch(value: string): string {
  return value
    .trim()
    .replace(/\s+(kommun|stad|region)$/i, "")
    .toLowerCase();
}

function findMunicipalityByInput(
  munis: MunicipalityClient[],
  value: string,
): MunicipalityClient | null {
  if (!value) return null;
  const normalized = normalizeMunicipalitySearch(value);
  return (
    munis.find(
      (m) =>
        normalizeMunicipalitySearch(m.name) === normalized ||
        normalizeMunicipalitySearch(m.city) === normalized ||
        normalizeMunicipalitySearch(municipalityDisplayName(m)) === normalized,
    ) ?? null
  );
}

export type MunicipalityComboboxProps = {
  id?: string;
  value: string;
  onChange: (name: string) => void;
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
  /**
   * Called when the operator picks a row from the dropdown (vs. typing
   * free text). Useful when the parent wants to react to a "registry hit"
   * — e.g. the source-add form auto-fills the URL from
   * `m.portalCandidates[0]`.
   */
  onPick?: (m: MunicipalityClient) => void;
};

export function MunicipalityCombobox({
  id,
  value,
  onChange,
  onPick,
  placeholder,
  required,
  disabled,
}: MunicipalityComboboxProps) {
  const munis = useMemo(() => allMunicipalities(), []);
  const registryEmpty = useMemo(() => isRegistryEmpty(), []);
  const anchorRef = useComboboxAnchor();
  const [query, setQuery] = useState("");

  // Resolve the parent's name string back to a muni row so the combobox's
  // checked-indicator and input value stay in sync after external updates
  // (initial load of an existing server's parameter values, etc.).
  const selected = useMemo<MunicipalityClient | null>(() => {
    return findMunicipalityByInput(munis, value);
  }, [munis, value]);
  const selectedPortal = selected ? preferredPortalFor(selected) : null;
  const isDisabled = disabled || registryEmpty;
  const emptyLabel = registryEmpty ? "(registry empty — run update:municipalities)" : "No matches.";

  return (
    <Combobox
      items={munis}
      value={selected}
      inputValue={query}
      onValueChange={(v) => {
        const m = (v ?? null) as MunicipalityClient | null;
        if (m) {
          onChange(m.name);
          onPick?.(m);
          setQuery("");
        } else if (selected) {
          onChange("");
        }
      }}
      onInputValueChange={setQuery}
      itemToStringLabel={(m) => municipalityDisplayName(m as MunicipalityClient)}
      itemToStringValue={(m) => (m as MunicipalityClient).name}
      isItemEqualToValue={(a, b) =>
        muniKey(a as MunicipalityClient) === muniKey(b as MunicipalityClient)
      }
      disabled={isDisabled}
    >
      <div ref={anchorRef} className="w-full min-w-0">
        <ComboboxTrigger
          disabled={isDisabled}
          render={
            <Button
              type="button"
              id={id}
              variant="outline"
              size="lg"
              className="h-auto min-h-9 w-full justify-between gap-2 px-3 py-2 text-left font-normal"
            />
          }
        >
          <span className="flex min-w-0 flex-1 items-center gap-2">
            {selected ? (
              <span className="border-border bg-surface-2 text-foreground inline-flex max-w-full min-w-0 items-center gap-2 rounded-md border px-2 py-1 text-xs">
                <MapPin className="text-brand size-3.5 shrink-0" />
                <span className="truncate font-medium">{municipalityDisplayName(selected)}</span>
                {selectedPortal ? (
                  <span className="text-muted-foreground hidden truncate font-mono sm:inline">
                    {selectedPortal}
                  </span>
                ) : null}
              </span>
            ) : value ? (
              <span className="truncate">{value}</span>
            ) : (
              <span className="text-muted-foreground truncate">
                {registryEmpty
                  ? "(registry empty — run update:municipalities)"
                  : (placeholder ?? "Start typing… e.g. Sundsvall")}
              </span>
            )}
          </span>
        </ComboboxTrigger>
      </div>
      <ComboboxContent
        anchor={anchorRef}
        side="bottom"
        align="start"
        sideOffset={4}
        collisionAvoidance={{ side: "none", align: "shift", fallbackAxisSide: "none" }}
        className="w-(--anchor-width) min-w-(--anchor-width)"
      >
        <ComboboxInput
          placeholder={placeholder ?? "Start typing… e.g. Sundsvall"}
          autoComplete="off"
          required={required}
          disabled={isDisabled}
          showTrigger={false}
          showClear
        />
        <ComboboxEmpty className="px-3 py-2 text-xs">{emptyLabel}</ComboboxEmpty>
        <ComboboxList>
          {(item: unknown) => {
            const m = item as MunicipalityClient;
            const portal = preferredPortalFor(m);
            const verified = m.verifiedPortals.length > 0;
            return (
              <ComboboxItem
                key={muniKey(m)}
                value={m}
                className={cn("items-start py-2 pr-8 pl-2", portal ? "flex-col" : "flex-row")}
              >
                <span className="font-medium">{municipalityDisplayName(m)}</span>
                {portal ? (
                  <span className="text-muted-foreground flex items-center gap-1.5 font-mono text-xs">
                    {portal}
                    {verified ? (
                      <span
                        className="bg-success/15 text-success rounded px-1 py-0.5 text-[10px] font-medium tracking-wide uppercase"
                        title="Confirmed Open ePlatform portal at script run time"
                      >
                        verified
                      </span>
                    ) : (
                      <span
                        className="bg-muted text-muted-foreground rounded px-1 py-0.5 text-[10px] font-medium tracking-wide uppercase"
                        title="No Open ePlatform portal confirmed for this municipality"
                      >
                        unverified
                      </span>
                    )}
                  </span>
                ) : null}
              </ComboboxItem>
            );
          }}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}

export function isMunicipalityRegistryEmpty(): boolean {
  return isRegistryEmpty();
}
