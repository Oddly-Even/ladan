"use client";

import { useTransition } from "react";
import { useSearchParams } from "next/navigation";
import { CalendarRange } from "lucide-react";

import { usePathname, useRouter } from "@/i18n/navigation";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export type CostPeriodOption = {
  /** Serialized period value (`month`, `month:1`, `rolling`). */
  value: string;
  label: string;
  /** `true` for the rolling window, so it sorts below the months with a separator. */
  rolling?: boolean;
};

/**
 * The reporting-window switch on /costs. Lists each recent calendar month plus
 * the rolling-30-day window, so an operator can step back to compare months.
 * Writes `?period=` (URL-driven so it survives reload and is shareable); the
 * current month drops the param for a clean URL. Affects spend figures only —
 * cost caps stay rolling-30-day.
 */
export function CostPeriodToggle({
  value,
  label,
  options,
}: {
  value: string;
  /** "Period" chrome label (already translated). */
  label: string;
  options: CostPeriodOption[];
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [isPending, startTransition] = useTransition();

  const labelFor = (v: string) => options.find((o) => o.value === v)?.label ?? options[0]?.label;
  const months = options.filter((o) => !o.rolling);
  const rolling = options.filter((o) => o.rolling);

  function onChange(next: string) {
    const params = new URLSearchParams(searchParams.toString());
    // The current month is the default — keep it out of the URL.
    if (next === "month") params.delete("period");
    else params.set("period", next);
    const qs = params.toString();
    startTransition(() => router.replace(qs ? `${pathname}?${qs}` : pathname));
  }

  return (
    <Select value={value} onValueChange={(v) => v && onChange(v)} disabled={isPending}>
      <SelectTrigger size="sm" aria-label={label} className="border-dashed">
        <CalendarRange className="size-3.5 shrink-0" aria-hidden />
        <SelectValue>
          {(v: unknown) => (
            <span className="truncate">
              <span className="text-muted-foreground">{label}: </span>
              {labelFor((v as string) ?? value)}
            </span>
          )}
        </SelectValue>
      </SelectTrigger>
      <SelectContent align="end">
        {months.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
        {rolling.length > 0 ? <SelectSeparator /> : null}
        {rolling.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
