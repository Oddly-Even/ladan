"use client";

import { useTranslations } from "next-intl";

import { Link } from "@/i18n/navigation";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { cn, initialsOf } from "@/lib/utils";

export type ActorLabelData = {
  kind: string;
  ref: string | null;
  name: string | null;
  href: string | null;
};

/**
 * Render an audit actor / resource creator as a name (with avatar) rather than
 * a raw id. Shared by the Logs viewer and the per-resource "created by"
 * indicator so both surfaces resolve and present actors identically.
 *
 * - With a resolved `name`: avatar initials + name, a "Du"/"You" tag when the
 *   actor is the signed-in operator, and a link to the actor's page when
 *   `showLink` and an `href` exist.
 * - Without a name (worker / system / a deleted user or key): the translated
 *   `kindLabel` plus the short ref, mirroring the old display so nothing blanks.
 */
export function ActorLabel({
  actor,
  kindLabel,
  isSelf = false,
  showLink = false,
  compact = false,
  inline = false,
  prefix,
  className,
}: {
  actor: ActorLabelData | null;
  /**
   * Already-translated actor-kind label, e.g. "Operator" / "API-nyckel". Shown
   * as the secondary line (non-compact) and as the fallback badge when the
   * actor has no resolved name.
   */
  kindLabel?: string;
  isSelf?: boolean;
  showLink?: boolean;
  /** Hide the secondary kind line when a name is present (resource columns). */
  compact?: boolean;
  /**
   * One muted line (no avatar) for stacking under a resource title. Renders
   * nothing when the actor has no resolved name — so an unknown creator simply
   * disappears instead of showing a placeholder dash.
   */
  inline?: boolean;
  /** Leading muted label for `inline` mode, e.g. "Created by". */
  prefix?: string;
  className?: string;
}) {
  const tCommon = useTranslations("Common");

  if (inline) {
    if (!actor?.name) return null;
    const youTag = isSelf ? (
      <Badge variant="soft" className="h-3.5 shrink-0 px-1 text-[9px]">
        {tCommon("you")}
      </Badge>
    ) : null;
    const nameEl =
      showLink && actor.href ? (
        <Link href={actor.href} className="truncate hover:underline" title={actor.ref ?? undefined}>
          {actor.name}
        </Link>
      ) : (
        <span className="truncate" title={actor.ref ?? undefined}>
          {actor.name}
        </span>
      );
    return (
      <span
        className={cn(
          "text-muted-foreground flex min-w-0 items-center gap-1 text-[11px]",
          className,
        )}
      >
        {prefix ? <span className="shrink-0">{prefix}</span> : null}
        {nameEl}
        {youTag}
      </span>
    );
  }

  if (!actor || !actor.name) {
    if (!actor) return null;
    return (
      <div className={cn("grid min-w-0 gap-1", className)}>
        {kindLabel ? (
          <Badge variant="secondary" className="w-fit">
            {kindLabel}
          </Badge>
        ) : null}
        {actor.ref ? (
          <span className="text-muted-foreground truncate font-mono text-[11px]" title={actor.ref}>
            {actor.ref}
          </span>
        ) : null}
      </div>
    );
  }

  const name = (
    <span
      className="text-foreground truncate text-[13px] font-medium"
      title={actor.ref ?? undefined}
    >
      {actor.name}
    </span>
  );

  return (
    <div className={cn("flex min-w-0 items-center gap-2", className)}>
      <Avatar size="sm" className="rounded-md">
        <AvatarFallback className="bg-brand-muted text-foreground rounded-md text-[10px] font-medium tracking-tight">
          {initialsOf(actor.name)}
        </AvatarFallback>
      </Avatar>
      <div className="grid min-w-0 gap-0.5">
        <div className="flex min-w-0 items-center gap-1.5">
          {showLink && actor.href ? (
            <Link href={actor.href} className="min-w-0 hover:underline">
              {name}
            </Link>
          ) : (
            name
          )}
          {isSelf ? (
            <Badge variant="soft" className="h-4 px-1.5 text-[10px]">
              {tCommon("you")}
            </Badge>
          ) : null}
        </div>
        {!compact && kindLabel ? (
          <span className="text-muted-foreground truncate text-[11px]">{kindLabel}</span>
        ) : null}
      </div>
    </div>
  );
}
