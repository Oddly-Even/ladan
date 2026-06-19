"use client";

import { useTransition } from "react";
import { useSearchParams } from "next/navigation";
import { ChevronLeft, ChevronRight } from "lucide-react";

import { usePathname, useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { ButtonGroup, ButtonGroupText } from "@/components/ui/button-group";

export type CostMonthOption = {
  /** Serialized period value (`month`, `month:1`, …). */
  value: string;
  label: string;
};

/**
 * The reporting-window control on /costs: a segmented `‹ Juni 2026 ›` pill that
 * steps through recent calendar months. `options` is current-month-first, so
 * the older direction is a higher index. Writes `?period=` (URL-driven, so it
 * survives reload and is shareable); the current month drops the param for a
 * clean URL. Affects spend figures only — the omfattning/åtkomst tables stay
 * rolling-30.
 */
export function CostPeriodStepper({
  value,
  options,
  prevLabel,
  nextLabel,
}: {
  value: string;
  options: CostMonthOption[];
  /** aria-label for the "older month" arrow. */
  prevLabel: string;
  /** aria-label for the "newer month" arrow. */
  nextLabel: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [isPending, startTransition] = useTransition();

  const idx = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );
  const current = options[idx] ?? options[0];

  function go(nextIdx: number) {
    const next = options[nextIdx];
    if (!next) return;
    const params = new URLSearchParams(searchParams.toString());
    if (next.value === "month") params.delete("period");
    else params.set("period", next.value);
    const qs = params.toString();
    startTransition(() => router.replace(qs ? `${pathname}?${qs}` : pathname));
  }

  const olderIdx = idx + 1; // previous month
  const newerIdx = idx - 1; // more recent month

  return (
    <ButtonGroup>
      <Button
        type="button"
        variant="outline"
        size="icon"
        aria-label={prevLabel}
        disabled={isPending || olderIdx >= options.length}
        onClick={() => go(olderIdx)}
      >
        <ChevronLeft className="size-4" strokeWidth={2} />
      </Button>
      <ButtonGroupText className="bg-card text-foreground min-w-[7rem] justify-center font-semibold">
        {current?.label}
      </ButtonGroupText>
      <Button
        type="button"
        variant="outline"
        size="icon"
        aria-label={nextLabel}
        disabled={isPending || newerIdx < 0}
        onClick={() => go(newerIdx)}
      >
        <ChevronRight className="size-4" strokeWidth={2} />
      </Button>
    </ButtonGroup>
  );
}
