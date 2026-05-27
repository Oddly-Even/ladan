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
import { useMemo } from "react";
import { Combobox } from "@base-ui/react/combobox";
import { Check } from "lucide-react";
import {
  allMunicipalities,
  isRegistryEmpty,
  preferredPortalFor,
  type MunicipalityClient,
} from "@/lib/crawler/open-eplatform/municipalities.client";

function muniKey(m: MunicipalityClient): string {
  return m.orgNumber ?? m.name;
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

  // Resolve the parent's name string back to a muni row so the combobox's
  // checked-indicator and input value stay in sync after external updates
  // (initial load of an existing server's parameter values, etc.).
  const selected = useMemo<MunicipalityClient | null>(() => {
    if (!value) return null;
    const lower = value.toLowerCase();
    return (
      munis.find((m) => m.name.toLowerCase() === lower || m.city.toLowerCase() === lower) ?? null
    );
  }, [munis, value]);

  return (
    <Combobox.Root
      items={munis}
      value={selected}
      inputValue={value}
      onValueChange={(v) => {
        const m = (v ?? null) as MunicipalityClient | null;
        if (m) {
          onChange(m.name);
          onPick?.(m);
        } else {
          onChange("");
        }
      }}
      onInputValueChange={(text) => {
        // Mirror typed text into the parent's stored name so the bare-string
        // form value stays in sync — even when the operator types something
        // the registry doesn't recognise (custom subdomain, name drift, …).
        // The selected-row indicator is driven by `value` independently.
        onChange(text);
      }}
      itemToStringLabel={(m) => (m as MunicipalityClient).name}
      isItemEqualToValue={(a, b) =>
        muniKey(a as MunicipalityClient) === muniKey(b as MunicipalityClient)
      }
    >
      <Combobox.Input
        id={id}
        placeholder={
          registryEmpty
            ? "(registry empty — run update:municipalities)"
            : (placeholder ?? "Start typing… e.g. Sundsvall")
        }
        autoComplete="off"
        required={required}
        disabled={disabled || registryEmpty}
        className="border-border bg-background focus-visible:ring-brand-ring placeholder:text-muted-foreground flex h-9 w-full rounded-md border px-3 py-1 text-sm shadow-xs transition-colors focus-visible:ring-[3px] focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
      />
      <Combobox.Portal>
        <Combobox.Positioner sideOffset={4} className="z-60 w-(--anchor-width)">
          <Combobox.Popup className="border-border bg-popover text-popover-foreground max-h-60 overflow-y-auto rounded-md border text-sm shadow-md">
            <Combobox.List className="grid">
              {(item: unknown) => {
                const m = item as MunicipalityClient;
                const portal = preferredPortalFor(m);
                const verified = m.verifiedPortals.length > 0;
                return (
                  <Combobox.Item
                    key={muniKey(m)}
                    value={m}
                    className="data-highlighted:bg-muted flex cursor-pointer flex-col items-start gap-0.5 px-3 py-2 outline-none"
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <span className="font-medium">{m.name}</span>
                      <Combobox.ItemIndicator>
                        <Check className="size-3" />
                      </Combobox.ItemIndicator>
                    </div>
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
                  </Combobox.Item>
                );
              }}
            </Combobox.List>
            <Combobox.Empty className="text-muted-foreground px-3 py-2 text-xs">
              No matches.
            </Combobox.Empty>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}

export function isMunicipalityRegistryEmpty(): boolean {
  return isRegistryEmpty();
}
