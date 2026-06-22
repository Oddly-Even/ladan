"use client";

import { useTranslations } from "next-intl";
import { ShieldCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { AUTHORITY_TIERS, type AuthorityTier } from "@/lib/authority/tiers";

export { AUTHORITY_TIERS, type AuthorityTier };

/** Returns a `(tier) => localized label` mapper for the `Authority` namespace. */
export function useTierLabel(): (tier: AuthorityTier) => string {
  const t = useTranslations("Authority");
  return (tier: AuthorityTier) => t(`tier.${tier}`);
}

/**
 * Provenance/integrity tier badge. The highest tier (`primary_law`) carries the
 * Falu-oxide wayfinding accent via the outline border; all tiers read as quiet
 * chrome so a list of mostly-general_web sources doesn't shout.
 */
export function AuthorityTierBadge({
  tier,
  className,
}: {
  tier: AuthorityTier;
  className?: string;
}) {
  const label = useTierLabel();
  const high = tier === "primary_law" || tier === "authority_guidance";
  return (
    <Badge variant="outline" className={className}>
      {high ? <ShieldCheck className="size-3" strokeWidth={1.75} /> : null}
      {label(tier)}
    </Badge>
  );
}
