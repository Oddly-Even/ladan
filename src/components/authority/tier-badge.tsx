"use client";

import { useTranslations } from "next-intl";
import { ShieldCheck } from "lucide-react";
import { LabelBadge, type LabelTone } from "@/components/lattice/label-badge";
import { AUTHORITY_TIERS, type AuthorityTier } from "@/lib/authority/tiers";

export { AUTHORITY_TIERS, type AuthorityTier };

/**
 * Per-tier tone (a trust ramp, low → high): grey for unreviewed working
 * material, teal once reviewed, green once approved, and a soft Falu-oxide
 * accent for the canonical contractual/legal top. Only the meaningful rungs
 * carry colour so a list of mostly-`draft` sources stays calm.
 */
export const AUTHORITY_TONES: Record<AuthorityTier, LabelTone> = {
  unverified: {
    variant: "outline",
    activeClassName: "",
    activeRowClass: "bg-surface-2 text-foreground",
    dotClass: "bg-muted-foreground/40",
  },
  draft: {
    variant: "outline",
    activeClassName: "",
    activeRowClass: "bg-surface-2 text-foreground",
    // A shade darker than `unverified` so working-material reads apart from no-claim.
    dotClass: "bg-muted-foreground/60",
  },
  reviewed: {
    variant: "tag",
    activeClassName: "data-active:bg-tag/15 data-active:text-tag",
    activeRowClass: "bg-tag/15 text-tag",
    dotClass: "bg-tag",
  },
  approved: {
    variant: "success",
    activeClassName: "data-active:bg-success-muted data-active:text-success",
    activeRowClass: "bg-success-muted text-success",
    dotClass: "bg-success",
  },
  contractual_or_legal: {
    variant: "soft",
    activeClassName: "data-active:bg-brand-muted data-active:text-brand-strong",
    activeRowClass: "bg-brand-muted text-brand-strong",
    dotClass: "bg-brand",
  },
};

/** Returns a `(tier) => localized label` mapper for the `Authority` namespace. */
export function useTierLabel(): (tier: AuthorityTier) => string {
  const t = useTranslations("Authority");
  return (tier: AuthorityTier) => t(`tier.${tier}`);
}

/**
 * Provenance/integrity tier badge, colour-coded by `AUTHORITY_TONES`. The
 * formally-vetted tiers (`approved`, `contractual_or_legal`) carry a shield.
 */
export function AuthorityTierBadge({
  tier,
  className,
}: {
  tier: AuthorityTier;
  className?: string;
}) {
  const label = useTierLabel();
  const high = tier === "contractual_or_legal" || tier === "approved";
  return (
    <LabelBadge
      label={label(tier)}
      variant={AUTHORITY_TONES[tier].variant}
      className={className}
      icon={high ? <ShieldCheck className="size-3" strokeWidth={1.75} /> : null}
    />
  );
}
