"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { Check, ChevronDown, Lock, Shield, ShieldCheck } from "lucide-react";

import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useRouter } from "@/i18n/navigation";
import type { LabelTone } from "@/components/lattice/label-badge";
import {
  AUTHORITY_TIERS,
  AUTHORITY_TONES,
  useTierLabel,
  type AuthorityTier,
} from "@/components/authority/tier-badge";
import {
  SENSITIVITY_LEVELS,
  SENSITIVITY_TONES,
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

/**
 * Compact read-only classification for dense lists: two colour-coded dots
 * (authority then sensitivity) that reveal both labels on hover/focus. The
 * dots are decorative — an `sr-only` summary carries the values for AT, so the
 * classification is announced without relying on the tooltip. Editing happens
 * on the source detail page (`SourceClassificationEditor`), never here.
 */
export function SourceClassificationChip({
  authorityTier,
  sensitivity,
  className,
}: SourceClassification & { className?: string }) {
  const tAuthority = useTranslations("Authority");
  const tConfidentiality = useTranslations("Confidentiality");
  const tierLabel = useTierLabel();
  const sensitivityLabel = useSensitivityLabel();
  const tierHigh = authorityTier === "approved" || authorityTier === "contractual_or_legal";
  const sensProtected = sensitivity === "confidential" || sensitivity === "restricted";

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span className={cn("inline-flex w-fit items-center gap-1", className)}>
            <Dot tone={AUTHORITY_TONES[authorityTier].dotClass} className="size-2" />
            <Dot tone={SENSITIVITY_TONES[sensitivity].dotClass} className="size-2" />
            <span className="sr-only">
              {tierLabel(authorityTier)}, {sensitivityLabel(sensitivity)}
            </span>
          </span>
        }
      />
      <TooltipContent className="flex-col items-stretch gap-1">
        <ChipRow
          tone={AUTHORITY_TONES[authorityTier].dotClass}
          icon={tierHigh ? <ShieldCheck className="size-3" strokeWidth={2} /> : null}
          value={tierLabel(authorityTier)}
          axis={tAuthority("label")}
        />
        <ChipRow
          tone={SENSITIVITY_TONES[sensitivity].dotClass}
          icon={sensProtected ? <Lock className="size-3" strokeWidth={2} /> : null}
          value={sensitivityLabel(sensitivity)}
          axis={tConfidentiality("label")}
        />
      </TooltipContent>
    </Tooltip>
  );
}

/** One axis row inside the classification tooltip: dot, value, muted axis name. */
function ChipRow({
  tone,
  icon,
  value,
  axis,
}: {
  tone: string;
  icon: React.ReactNode;
  value: string;
  axis: string;
}) {
  return (
    <span className="flex items-center gap-1.5 whitespace-nowrap">
      <Dot tone={tone} className="size-1.5" />
      {icon}
      <span className="font-medium">{value}</span>
      <span className="text-background/55">{axis}</span>
    </span>
  );
}

/** Leading colour dot for a level, sized per surface. */
function Dot({ tone, className }: { tone: string; className?: string }) {
  return <span className={cn("shrink-0 rounded-full", tone, className)} aria-hidden />;
}

/**
 * Decorative spectrum of the axis' rung tones, highest-first (so it reads
 * oxide → green → teal → grey, matching the card order). Shown under an
 * expanded wide axis as the divider; reuses each rung's dot tone, no new tokens.
 */
function LadderBar<T extends string>({
  ordered,
  tones,
}: {
  ordered: readonly T[];
  tones: Record<T, LabelTone>;
}) {
  return (
    <div className="flex h-1.5 overflow-hidden rounded-full" aria-hidden>
      {ordered.map((v) => (
        <span key={v} className={cn("flex-1", tones[v].dotClass)} />
      ))}
    </div>
  );
}

/** Two-digit rank, highest rung first (`01` = top of the ladder). */
function displayNum(reversedIndex: number): string {
  return String(reversedIndex + 1).padStart(2, "0");
}

/** One axis, fully described — shared by the wide grid and the compact rail. */
type AxisConfig<T extends string> = {
  value: T;
  onChange: (next: T) => void;
  /** Ascending ladder; both surfaces render it highest-first (reversed). */
  values: readonly T[];
  tones: Record<T, LabelTone>;
  labelOf: (v: T) => string;
  descOf: (v: T) => string;
  axisLabel: string;
  subtitle: string;
};

/**
 * Wide variant: rests collapsed as a one-line summary (label + current value +
 * chevron) to keep the page short, since classification is set rarely. Expanding
 * reveals the ladder spectrum and a horizontal card per rung; the selected card
 * carries a brand top-stripe + box + check, the rest show their rank number.
 * Highest rung first. A pick leaves the axis open (deliberate wide editor).
 */
function WideAxis<T extends string>({
  value,
  onChange,
  values,
  tones,
  labelOf,
  descOf,
  axisLabel,
  subtitle,
}: AxisConfig<T>) {
  const [open, setOpen] = useState(false);
  const ordered = [...values].reverse();
  return (
    <div className="grid gap-2.5">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="hover:bg-surface-2 -mx-2 flex items-baseline justify-between gap-3 rounded-md px-2 py-1.5 text-left transition-colors"
      >
        <h3 className="text-foreground text-sm font-semibold">
          {axisLabel} <span className="text-muted-foreground text-xs font-normal">{subtitle}</span>
        </h3>
        <span className="text-foreground flex items-center gap-1.5 text-sm font-medium">
          <Dot tone={tones[value].dotClass} className="size-2" />
          {labelOf(value)}
          <ChevronDown
            className={cn(
              "text-muted-foreground size-4 transition-transform",
              open && "rotate-180",
            )}
            aria-hidden
          />
        </span>
      </button>
      {open ? (
        <>
          <LadderBar ordered={ordered} tones={tones} />
          <div
            role="radiogroup"
            aria-label={axisLabel}
            className="grid gap-2.5"
            style={{ gridTemplateColumns: `repeat(${ordered.length}, minmax(0, 1fr))` }}
          >
            {ordered.map((v, i) => {
              const active = v === value;
              return (
                <button
                  key={v}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => onChange(v)}
                  className={cn(
                    "rounded-lg border border-t-2 px-3 py-3 text-left transition-colors",
                    active
                      ? "border-border border-t-brand bg-card shadow-sm"
                      : "border-border-subtle bg-surface-1 hover:bg-surface-2 border-t-transparent",
                  )}
                >
                  <div className="flex items-center justify-between">
                    <Dot tone={tones[v].dotClass} className="size-2" />
                    {active ? (
                      <Check className="text-brand size-4 shrink-0" strokeWidth={2} />
                    ) : (
                      <span className="text-muted-foreground font-mono text-xs tabular-nums">
                        {displayNum(i)}
                      </span>
                    )}
                  </div>
                  <div className="text-foreground mt-2 text-sm font-semibold">{labelOf(v)}</div>
                  <p className="text-muted-foreground mt-1 text-xs leading-snug">{descOf(v)}</p>
                </button>
              );
            })}
          </div>
        </>
      ) : null}
    </div>
  );
}

/**
 * The combined-handling card (wide only): a plain-language restatement of how a
 * source is treated under the chosen authority × sensitivity pair.
 */
function EffectCard({
  label,
  values,
  sentence,
}: {
  label: string;
  values: React.ReactNode;
  sentence: string;
}) {
  return (
    <div className="bg-surface-1 border-border-subtle border-l-brand flex items-start gap-3 rounded-xl border border-l-2 p-4">
      <span className="bg-surface-2 text-muted-foreground grid size-9 shrink-0 place-items-center rounded-lg">
        <Shield className="size-4" strokeWidth={1.75} aria-hidden />
      </span>
      <div className="min-w-0">
        <div className="text-muted-foreground font-mono text-[10px] tracking-[0.08em] uppercase">
          {label}
        </div>
        <div className="text-foreground mt-1 flex items-center gap-2 text-base font-semibold">
          {values}
        </div>
        <p className="text-muted-foreground mt-1 text-sm">{sentence}</p>
      </div>
    </div>
  );
}

/**
 * Compact rail variant: each axis rests collapsed, showing only the selected
 * level. Expanding reveals the vertical scale (rang-prick → namn → bock/rank);
 * the selected row carries the brand left-stripe. A pick collapses it again.
 */
function CollapsibleAxis<T extends string>({
  value,
  onChange,
  values,
  tones,
  labelOf,
  axisLabel,
}: AxisConfig<T>) {
  const [open, setOpen] = useState(false);
  const ordered = [...values].reverse();
  return (
    <div className="grid gap-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="hover:bg-surface-2 flex w-full items-center justify-between gap-2 rounded-md px-1 py-1.5 text-left transition-colors"
      >
        <span className="text-foreground text-[13px] font-medium">{axisLabel}</span>
        <span className="text-foreground flex items-center gap-1.5 text-[13px] font-medium">
          <Dot tone={tones[value].dotClass} className="size-1.5" />
          {labelOf(value)}
          <ChevronDown
            className={cn(
              "text-muted-foreground size-3.5 transition-transform",
              open && "rotate-180",
            )}
            aria-hidden
          />
        </span>
      </button>
      {open ? (
        <div
          role="radiogroup"
          aria-label={axisLabel}
          className="border-border-subtle grid gap-0.5 rounded-lg border p-1"
        >
          {ordered.map((v, i) => {
            const active = v === value;
            return (
              <button
                key={v}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => {
                  onChange(v);
                  setOpen(false);
                }}
                className={cn(
                  "flex items-center gap-2 rounded-md border border-l-2 px-2 py-1.5 text-left text-[13px] transition-colors",
                  active
                    ? "border-border border-l-brand bg-card text-foreground font-semibold"
                    : "text-muted-foreground hover:bg-surface-2 hover:text-foreground border-transparent border-l-transparent",
                )}
              >
                <Dot tone={tones[v].dotClass} className="size-1.5" />
                <span className="flex-1">{labelOf(v)}</span>
                {active ? (
                  <Check className="text-brand size-3.5 shrink-0" strokeWidth={2} />
                ) : (
                  <span className="text-muted-foreground font-mono text-[11px] tabular-nums">
                    {displayNum(i)}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Custom persistence for surfaces whose labels do NOT live on a `data_source`
 * row (uploaded files carry their own). When provided, `sourceId` is unused.
 */
export type ClassificationSetters = {
  setAuthorityTier: (tier: AuthorityTier) => Promise<unknown>;
  setSensitivity: (level: SensitivityLevel) => Promise<unknown>;
};

export type SourceClassificationEditorProps = SourceClassification & {
  /** The `data_source` id (every source-kind row carries one). Unused with `setters`. */
  sourceId?: string;
  /** Collection slug for path revalidation after a change. */
  collectionSlug: string;
  /** Override the default `data_source` command-layer writes. */
  setters?: ClassificationSetters;
  /** Called after a successful write (dialogs refresh their own list state). */
  onSaved?: () => void;
  /**
   * `horizontal` (default) is the wide card grid + effect card for detail pages.
   * `vertical` is the collapsible rail control for narrow sidebars.
   */
  orientation?: "horizontal" | "vertical";
  className?: string;
};

/**
 * The source-level classification editor: one colour-coded control per axis
 * (authority ramp grey→blue→green→oxide, sensitivity ramp green→grey→amber→red).
 * Each change writes through the shared command layer
 * (`set_source_authority_tier` / `set_source_sensitivity`, which fan out across
 * the source's space-links) and refreshes.
 */
export function SourceClassificationEditor({
  sourceId,
  collectionSlug,
  authorityTier,
  sensitivity,
  setters,
  onSaved,
  orientation = "horizontal",
  className,
}: SourceClassificationEditorProps) {
  const tAuthority = useTranslations("Authority");
  const tConfidentiality = useTranslations("Confidentiality");
  const tClass = useTranslations("Classification");
  const tierLabel = useTierLabel();
  const sensitivityLabel = useSensitivityLabel();
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  const setTier = (tier: AuthorityTier) => {
    if (tier === authorityTier) return;
    startTransition(async () => {
      if (setters) {
        await setters.setAuthorityTier(tier);
      } else if (sourceId) {
        await setSourceAuthorityTierAction(sourceId, tier, collectionSlug);
      }
      onSaved?.();
      router.refresh();
    });
  };
  const setLevel = (level: SensitivityLevel) => {
    if (level === sensitivity) return;
    startTransition(async () => {
      if (setters) {
        await setters.setSensitivity(level);
      } else if (sourceId) {
        await setSourceSensitivityAction(sourceId, level, collectionSlug);
      }
      onSaved?.();
      router.refresh();
    });
  };

  const authorityAxis: AxisConfig<AuthorityTier> = {
    value: authorityTier,
    onChange: setTier,
    values: AUTHORITY_TIERS,
    tones: AUTHORITY_TONES,
    labelOf: tierLabel,
    descOf: (v) => tAuthority(`desc.${v}`),
    axisLabel: tAuthority("label"),
    subtitle: tAuthority("subtitle"),
  };
  const sensitivityAxis: AxisConfig<SensitivityLevel> = {
    value: sensitivity,
    onChange: setLevel,
    values: SENSITIVITY_LEVELS,
    tones: SENSITIVITY_TONES,
    labelOf: sensitivityLabel,
    descOf: (v) => tConfidentiality(`desc.${v}`),
    axisLabel: tConfidentiality("label"),
    subtitle: tConfidentiality("subtitle"),
  };

  if (orientation === "vertical") {
    return (
      <div className={cn("grid gap-2", className)} aria-busy={pending}>
        <CollapsibleAxis {...authorityAxis} />
        <CollapsibleAxis {...sensitivityAxis} />
      </div>
    );
  }

  // "Källan {visibility}, och {citation}." — one clause per axis, composed.
  const effectSentence = tClass("effect.template", {
    visibility: tConfidentiality(`visibility.${sensitivity}`),
    citation: tAuthority(`citation.${authorityTier}`),
  });

  return (
    <div className={cn("grid gap-6", className)} aria-busy={pending}>
      <WideAxis {...authorityAxis} />
      <WideAxis {...sensitivityAxis} />
      <EffectCard
        label={tClass("effect.label")}
        sentence={effectSentence}
        values={
          <>
            <span className="flex items-center gap-1.5">
              <Dot tone={AUTHORITY_TONES[authorityTier].dotClass} className="size-2" />
              {tierLabel(authorityTier)}
            </span>
            <span className="text-muted-foreground font-normal">·</span>
            <span className="flex items-center gap-1.5">
              <Dot tone={SENSITIVITY_TONES[sensitivity].dotClass} className="size-2" />
              {sensitivityLabel(sensitivity)}
            </span>
          </>
        }
      />
    </div>
  );
}
