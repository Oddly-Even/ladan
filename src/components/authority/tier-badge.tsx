"use client";

import { useTranslations } from "next-intl";
import { ShieldCheck } from "lucide-react";
import { LabelBadge } from "@/components/lattice/label-badge";
import { AUTHORITY_TIERS, type AuthorityTier } from "@/lib/authority/tiers";

export { AUTHORITY_TIERS, type AuthorityTier };

/** Returns a `(tier) => localized label` mapper for the `Authority` namespace. */
export function useTierLabel(): (tier: AuthorityTier) => string {
  const t = useTranslations("Authority");
  return (tier: AuthorityTier) => t(`tier.${tier}`);
}

/**
 * Provenance/integrity tier badge. The formally-vetted tiers (`approved`,
 * `contractual_or_legal`) carry a shield; all tiers read as quiet chrome so a
 * list of mostly-`draft` sources doesn't shout.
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
      className={className}
      icon={high ? <ShieldCheck className="size-3" strokeWidth={1.75} /> : null}
    />
  );
}
