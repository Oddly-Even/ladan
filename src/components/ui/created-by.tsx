"use client";

import { useFormatter, useTranslations } from "next-intl";

import { ActorLabel, type ActorLabelData } from "@/components/ui/actor-label";
import { cn } from "@/lib/utils";

/**
 * Uniform "who + when created" rendering. Every list shows this in its SKAPAD
 * column and every detail page shows it in the header, so an operator always
 * looks in the same place. Both reuse `ActorLabel` (inline mode), which renders
 * nothing when the creator is unknown — so a seeded/unattributed resource shows
 * the date alone, never a placeholder dash.
 */
export type CreatedByProps = {
  /** ISO timestamp of the resource's creation. */
  createdAtIso: string;
  /** Resolved creator (from `loadCreators`), or null when unknown. */
  createdBy: ActorLabelData | null;
  createdByIsSelf: boolean;
  className?: string;
};

/** List SKAPAD-column cell: short date over a muted "av {name} · Du" line. */
export function CreatedByCell({
  createdAtIso,
  createdBy,
  createdByIsSelf,
  className,
}: CreatedByProps) {
  const format = useFormatter();
  const tCommon = useTranslations("Common");
  return (
    <div className={cn("grid gap-0.5", className)}>
      <span className="text-muted-foreground text-[12px]">
        {format.dateTime(new Date(createdAtIso), { day: "numeric", month: "short" })}
      </span>
      <ActorLabel actor={createdBy} isSelf={createdByIsSelf} inline prefix={tCommon("by")} />
    </div>
  );
}

/** Detail-header meta line: "Skapad av {name} · Du · {date}" (date-only when unknown). */
export function CreatedByMeta({
  createdAtIso,
  createdBy,
  createdByIsSelf,
  className,
}: CreatedByProps) {
  const format = useFormatter();
  const tCommon = useTranslations("Common");
  const date = format.dateTime(new Date(createdAtIso), {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  if (createdBy?.name) {
    return (
      <span
        className={cn(
          "text-muted-foreground flex flex-wrap items-center gap-1.5 text-[12px]",
          className,
        )}
      >
        <ActorLabel
          actor={createdBy}
          isSelf={createdByIsSelf}
          inline
          showLink
          prefix={tCommon("createdBy")}
          className="text-[12px]"
        />
        <span aria-hidden>·</span>
        <span>{date}</span>
      </span>
    );
  }
  return (
    <span className={cn("text-muted-foreground text-[12px]", className)}>
      {tCommon("created")} {date}
    </span>
  );
}
