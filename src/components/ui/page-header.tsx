import Link from "next/link";
import { cn } from "@/lib/utils";

/**
 * Consistent page chrome. Every authed page renders this at the top so the
 * vertical rhythm and typography scale stay uniform.
 *
 *  ┌────────────────────────────────────────────────────────┐
 *  │ ← Back (optional)                                      │
 *  │                                                        │
 *  │ Title (h1, -0.015em tracking)            [Action slot] │
 *  │ Subtitle (text-[13px], muted, max-w-2xl)               │
 *  │ ──────────────────────────────────────────────────────  │  border-b-subtle
 *  └────────────────────────────────────────────────────────┘
 */
export function PageHeader({
  title,
  subtitle,
  backHref,
  backLabel = "Back",
  action,
  className,
}: {
  title: string;
  subtitle?: React.ReactNode;
  backHref?: string;
  backLabel?: string;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <header className={cn("border-border-subtle mb-6 border-b pb-5", className)}>
      {backHref ? (
        <Link
          href={backHref}
          className="text-muted-foreground hover:text-foreground mb-3 inline-flex items-center gap-1 text-xs transition-colors"
        >
          <span aria-hidden>←</span>
          {backLabel}
        </Link>
      ) : null}
      <div className="flex items-start justify-between gap-6">
        <div className="min-w-0">
          <h1 className="text-foreground text-[22px] leading-7 font-semibold tracking-[-0.015em]">
            {title}
          </h1>
          {subtitle ? (
            <p className="text-muted-foreground mt-1 max-w-2xl text-[13px] leading-5">{subtitle}</p>
          ) : null}
        </div>
        {action ? <div className="shrink-0">{action}</div> : null}
      </div>
    </header>
  );
}
