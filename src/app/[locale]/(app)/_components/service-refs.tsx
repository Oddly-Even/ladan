"use client";

/**
 * Shared service-relationship primitives — the three treatments every
 * technical surface uses to point back at Tjänster:
 *
 *  - `ServiceChip` / `ServiceChips`: the plural "used by services" treatment
 *    for SHARED dependencies (collections, sources, MCP endpoints, models).
 *  - `ServiceOwnerNotice`: the singular "channel of service X" treatment for
 *    OWNED channel resources (grants, service-backed chat endpoints) — policy
 *    and lifecycle are edited on the service, so the notice replaces editors.
 *  - `AffectedServicesWarning`: the impact warning shown before disruptive
 *    changes to shared dependencies.
 *
 * Archived services stay visible (muted, suffixed) so technical objects never
 * appear ownerless. Data comes from `src/lib/services/relations.ts`.
 */
import { Blocks, TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";

import { Badge, badgeVariants } from "@/components/ui/badge";
import { Callout } from "@/components/ui/callout";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { Link } from "@/i18n/navigation";
import type { ServiceRef } from "@/lib/services/relations";
import { cn } from "@/lib/utils";

/** Anchored deep link into the service page (mirrors `serviceHref`). */
function href(service: ServiceRef, anchor?: "knowledge" | "channels" | "quality"): string {
  return anchor ? `/services/${service.slug}#${anchor}` : `/services/${service.slug}`;
}

export function ServiceChip({
  service,
  anchor,
  className,
}: {
  service: ServiceRef;
  anchor?: "knowledge" | "channels" | "quality";
  className?: string;
}) {
  const t = useTranslations("ServiceRefs");
  return (
    <Badge
      variant={service.archived ? "neutral" : "soft"}
      className={cn("max-w-56", className)}
      render={<Link href={href(service, anchor)} />}
    >
      <Blocks aria-hidden />
      <span className="truncate">
        {service.name}
        {service.archived ? ` ${t("archivedSuffix")}` : null}
      </span>
    </Badge>
  );
}

/**
 * The plural "used by services" chip row. Caps at `max` chips and folds the
 * rest into a "+N" tail; `compact` renders only a count chip (for dense
 * registries that must not repeat every name).
 */
export function ServiceChips({
  services,
  anchor,
  max = 3,
  compact = false,
  className,
}: {
  services: ServiceRef[];
  anchor?: "knowledge" | "channels" | "quality";
  max?: number;
  compact?: boolean;
  className?: string;
}) {
  const t = useTranslations("ServiceRefs");
  if (services.length === 0) return null;
  if (compact) {
    if (services.length === 1) {
      const service = services[0]!;
      return (
        <Badge
          variant="neutral"
          className={className}
          title={service.name}
          render={<Link href={href(service, anchor)} />}
        >
          <Blocks aria-hidden />
          {t("usedByCount", { count: 1 })}
        </Badge>
      );
    }
    return (
      <Popover>
        <PopoverTrigger
          className={cn(badgeVariants({ variant: "neutral" }), className)}
          aria-label={t("showServices", { count: services.length })}
        >
          <Blocks aria-hidden />
          {t("usedByCount", { count: services.length })}
        </PopoverTrigger>
        <PopoverContent align="start" className="w-64">
          <PopoverTitle className="font-mono text-[11px] tracking-wide uppercase">
            {t("popoverTitle")}
          </PopoverTitle>
          <div className="flex flex-wrap gap-1.5">
            {services.map((service) => (
              <ServiceChip key={service.id} service={service} anchor={anchor} />
            ))}
          </div>
        </PopoverContent>
      </Popover>
    );
  }
  const shown = services.slice(0, max);
  const rest = services.length - shown.length;
  return (
    <span className={cn("inline-flex flex-wrap items-center gap-1", className)}>
      {shown.map((service) => (
        <ServiceChip key={service.id} service={service} anchor={anchor} />
      ))}
      {rest > 0 ? (
        <Badge
          variant="neutral"
          title={services
            .slice(max)
            .map((s) => s.name)
            .join(", ")}
        >
          +{rest}
        </Badge>
      ) : null}
    </span>
  );
}

/**
 * Singular ownership notice for a service-owned channel resource. Replaces
 * the scope/provision/delete editors on the owned object's page: the fix is
 * one click away on the service, never a duplicated form here.
 */
export function ServiceOwnerNotice({
  service,
  anchor = "channels",
  description,
  className,
}: {
  service: ServiceRef;
  anchor?: "knowledge" | "channels" | "quality";
  /** Surface-specific body; defaults to the generic policy/lifecycle copy. */
  description?: React.ReactNode;
  className?: string;
}) {
  const t = useTranslations("ServiceRefs");
  return (
    <Callout
      variant="info"
      icon={<Blocks aria-hidden />}
      title={t("owner.title", { service: service.name })}
      className={className}
    >
      <p>{description ?? t("owner.body")}</p>
      <p className="mt-1.5">
        <Link href={href(service, anchor)} className="text-primary font-medium hover:underline">
          {t("owner.link")}
        </Link>
      </p>
    </Callout>
  );
}

/**
 * Affected-service impact warning for disruptive actions on shared
 * dependencies (pause/delete a source, reconfigure an endpoint, …). Rendered
 * inside confirm dialogs and danger zones; hidden when nothing is affected.
 */
export function AffectedServicesWarning({
  services,
  anchor = "knowledge",
  description,
  className,
}: {
  services: ServiceRef[];
  anchor?: "knowledge" | "channels" | "quality";
  /** Surface-specific consequence copy; defaults to the generic warning. */
  description?: React.ReactNode;
  className?: string;
}) {
  const t = useTranslations("ServiceRefs");
  if (services.length === 0) return null;
  return (
    <Callout
      variant="warning"
      icon={<TriangleAlert aria-hidden />}
      title={t("affected.title", { count: services.length })}
      className={className}
    >
      <p>{description ?? t("affected.body")}</p>
      <div className="mt-2">
        <ServiceChips services={services} anchor={anchor} max={5} />
      </div>
    </Callout>
  );
}
