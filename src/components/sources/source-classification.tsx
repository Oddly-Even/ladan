"use client";

import { useTransition } from "react";
import { useTranslations } from "next-intl";
import { Check, Pencil } from "lucide-react";

import { cn } from "@/lib/utils";
import { useRouter } from "@/i18n/navigation";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SegmentedToggle, type SegmentedOption } from "@/components/ui/segmented-toggle";
import type { LabelTone } from "@/components/lattice/label-badge";
import {
  AUTHORITY_TIERS,
  AUTHORITY_TONES,
  AuthorityTierBadge,
  useTierLabel,
  type AuthorityTier,
} from "@/components/authority/tier-badge";
import {
  SENSITIVITY_LEVELS,
  SENSITIVITY_TONES,
  SensitivityBadge,
  useSensitivityLabel,
  type SensitivityLevel,
} from "@/components/confidentiality/sensitivity-badge";
import { setSourceAuthorityTierAction, setSourceSensitivityAction } from "@/app/actions/sources";

/**
 * The two security labels a data source carries: its provenance/authority tier
 * (Biba integrity) and its confidentiality/sensitivity level (Bell-LaPadula).
 * Both live on `data_source` and re-label every document the source owns, with
 * no re-embed. See `docs/authority-tiers.md` and `docs/data-sensitivity.md`.
 */
export type SourceClassification = {
  authorityTier: AuthorityTier;
  sensitivity: SensitivityLevel;
};

/** Read-only pair of colour-coded badges. Use anywhere a source is listed. */
export function SourceClassificationBadges({
  authorityTier,
  sensitivity,
  className,
}: SourceClassification & { className?: string }) {
  return (
    <div className={cn("flex flex-wrap items-center gap-1.5", className)}>
      <AuthorityTierBadge tier={authorityTier} />
      <SensitivityBadge level={sensitivity} />
    </div>
  );
}

/** A colour dot + label, the segment content for the horizontal toggle. */
function dotLabel(text: string, dotClass: string) {
  return (
    <span className="flex items-center gap-1.5">
      <span className={cn("size-1.5 shrink-0 rounded-full", dotClass)} aria-hidden />
      {text}
    </span>
  );
}

type Axis<T extends string> = {
  value: T;
  onChange: (next: T) => void;
  values: readonly T[];
  tones: Record<T, LabelTone>;
  labelOf: (v: T) => string;
  axisLabel: string;
};

/**
 * Compact vertical option list for narrow rails: full-width rows, a colour dot,
 * and the selected row tinted with its tone (no heavy segmented track). Highest
 * rung first, matching the read-only badges.
 */
function VerticalAxis<T extends string>({
  value,
  onChange,
  values,
  tones,
  labelOf,
  axisLabel,
}: Axis<T>) {
  return (
    <div role="radiogroup" aria-label={axisLabel} className="grid gap-0.5">
      {[...values].reverse().map((v) => {
        const active = v === value;
        return (
          <button
            key={v}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(v)}
            className={cn(
              "flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] transition-colors",
              active
                ? cn(tones[v].activeRowClass, "font-semibold")
                : "text-muted-foreground hover:bg-surface-2 hover:text-foreground",
            )}
          >
            <span className={cn("size-1.5 shrink-0 rounded-full", tones[v].dotClass)} aria-hidden />
            <span className="flex-1">{labelOf(v)}</span>
            {active ? <Check className="size-3.5 shrink-0" strokeWidth={2} /> : null}
          </button>
        );
      })}
    </div>
  );
}

export type SourceClassificationEditorProps = SourceClassification & {
  /** The `data_source` id (every source-kind row carries one). */
  sourceId: string;
  /** Collection slug for path revalidation after a change. */
  collectionSlug: string;
  /**
   * `horizontal` (default) is the colour-coded segmented toggle for wide pages.
   * `vertical` is the compact option list for narrow rails / popovers.
   */
  orientation?: "horizontal" | "vertical";
  className?: string;
};

/**
 * The source-level classification editor: a colour-coded control per axis
 * (authority ramp grey→green→oxide, sensitivity ramp grey→amber→red). Each
 * change writes through the shared command layer (`set_source_authority_tier` /
 * `set_source_sensitivity`, which fan out across the source's space-links) and
 * refreshes.
 */
export function SourceClassificationEditor({
  sourceId,
  collectionSlug,
  authorityTier,
  sensitivity,
  orientation = "horizontal",
  className,
}: SourceClassificationEditorProps) {
  const tAuthority = useTranslations("Authority");
  const tConfidentiality = useTranslations("Confidentiality");
  const tierLabel = useTierLabel();
  const sensitivityLabel = useSensitivityLabel();
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  const setTier = (tier: AuthorityTier) => {
    if (tier === authorityTier) return;
    startTransition(async () => {
      await setSourceAuthorityTierAction(sourceId, tier, collectionSlug);
      router.refresh();
    });
  };
  const setLevel = (level: SensitivityLevel) => {
    if (level === sensitivity) return;
    startTransition(async () => {
      await setSourceSensitivityAction(sourceId, level, collectionSlug);
      router.refresh();
    });
  };

  if (orientation === "vertical") {
    return (
      <div className={cn("grid gap-4", className)} aria-busy={pending}>
        <div className="grid gap-1.5">
          <Label className="text-[11px]">{tAuthority("label")}</Label>
          <VerticalAxis
            value={authorityTier}
            onChange={setTier}
            values={AUTHORITY_TIERS}
            tones={AUTHORITY_TONES}
            labelOf={tierLabel}
            axisLabel={tAuthority("label")}
          />
        </div>
        <div className="grid gap-1.5">
          <Label className="text-[11px]">{tConfidentiality("label")}</Label>
          <VerticalAxis
            value={sensitivity}
            onChange={setLevel}
            values={SENSITIVITY_LEVELS}
            tones={SENSITIVITY_TONES}
            labelOf={sensitivityLabel}
            axisLabel={tConfidentiality("label")}
          />
        </div>
      </div>
    );
  }

  // Highest rung first, matching the read-only badges and the ladder docs.
  const authorityOptions: SegmentedOption<AuthorityTier>[] = [...AUTHORITY_TIERS]
    .reverse()
    .map((tier) => ({
      value: tier,
      label: dotLabel(tierLabel(tier), AUTHORITY_TONES[tier].dotClass),
      className: AUTHORITY_TONES[tier].activeClassName,
    }));
  const sensitivityOptions: SegmentedOption<SensitivityLevel>[] = [...SENSITIVITY_LEVELS]
    .reverse()
    .map((level) => ({
      value: level,
      label: dotLabel(sensitivityLabel(level), SENSITIVITY_TONES[level].dotClass),
      className: SENSITIVITY_TONES[level].activeClassName,
    }));

  return (
    <div className={cn("grid gap-4", className)} aria-busy={pending}>
      <div className="grid gap-1.5">
        <Label>{tAuthority("label")}</Label>
        <SegmentedToggle
          value={authorityTier}
          onValueChange={setTier}
          options={authorityOptions}
          listClassName="w-full"
          aria-label={tAuthority("label")}
        />
      </div>
      <div className="grid gap-1.5">
        <Label>{tConfidentiality("label")}</Label>
        <SegmentedToggle
          value={sensitivity}
          onValueChange={setLevel}
          options={sensitivityOptions}
          listClassName="w-full"
          aria-label={tConfidentiality("label")}
        />
      </div>
    </div>
  );
}

/**
 * Compact control for tight rails (e.g. the curated sidebar): the colour-coded
 * badges with a pencil, opening the vertical editor in a popover so the rail
 * stays short.
 */
export function SourceClassificationPopover(props: SourceClassificationEditorProps) {
  const t = useTranslations("Classification");
  return (
    <Popover>
      <PopoverTrigger
        aria-label={t("edit")}
        className="border-border bg-card hover:bg-surface-2 flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors"
      >
        <SourceClassificationBadges
          authorityTier={props.authorityTier}
          sensitivity={props.sensitivity}
        />
        <Pencil className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-60">
        <SourceClassificationEditor {...props} orientation="vertical" />
      </PopoverContent>
    </Popover>
  );
}
