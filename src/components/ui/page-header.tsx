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
    <header className={cn("border-b border-border-subtle pb-5 mb-6", className)}>
      {backHref ? (
        <Link
          href={backHref}
          className="mb-3 inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
        >
          <span aria-hidden>←</span>
          {backLabel}
        </Link>
      ) : null}
      <div className="flex items-start justify-between gap-6">
        <div className="min-w-0">
          <h1
            className="text-[22px] font-semibold leading-7 tracking-[-0.015em] text-foreground"
          >
            {title}
          </h1>
          {subtitle ? (
            <p className="mt-1 max-w-2xl text-[13px] leading-5 text-muted-foreground">
              {subtitle}
            </p>
          ) : null}
        </div>
        {action ? <div className="shrink-0">{action}</div> : null}
      </div>
    </header>
  );
}
