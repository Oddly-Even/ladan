import { useTranslations } from "next-intl";
import Link from "next/link";
import { cn } from "@/lib/utils";

/**
 * Consistent page chrome. Every authed page renders this at the top so the
 * vertical rhythm and typography scale stay uniform.
 *
 *  ┌────────────────────────────────────────────────────────┐
 *  │ ← Back (optional)                                      │
 *  │                                                        │
 *  │ [media]  Title (h1, -0.015em tracking)   [Action slot] │
 *  │          Subtitle (text-[14px], muted, max-w-[62ch])   │
 *  │ ──────────────────────────────────────────────────────  │  border-b-subtle
 *  └────────────────────────────────────────────────────────┘
 *
 * `media` is an optional leading slot (e.g. an identity avatar) rendered to the
 * left of the title/subtitle block.
 */
export function PageHeader({
  title,
  subtitle,
  eyebrow,
  media,
  backHref,
  backLabel,
  action,
  className,
}: {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  /** Mono uppercase brand label above the title (e.g. a format/section tag). */
  eyebrow?: React.ReactNode;
  media?: React.ReactNode;
  backHref?: string;
  backLabel?: string;
  action?: React.ReactNode;
  className?: string;
}) {
  // `useTranslations` (not `getTranslations`) because this primitive is
  // rendered from both Server and Client Components — next-intl supports the
  // hook in both. The default used to be a hardcoded English "Back".
  const t = useTranslations("Common");
  return (
    <header className={cn("mb-[26px]", className)}>
      {backHref ? (
        <Link
          href={backHref}
          className="text-muted-foreground hover:text-foreground mb-3 inline-flex items-center gap-1 text-xs transition-colors"
        >
          <span aria-hidden>←</span>
          {backLabel ?? t("back")}
        </Link>
      ) : null}
      <div className="flex items-start justify-between gap-6">
        <div className="flex min-w-0 items-start gap-4">
          {media ? <div className="shrink-0">{media}</div> : null}
          <div className="min-w-0 pt-0.5">
            {eyebrow ? (
              <div className="text-brand-strong mb-2 flex items-center gap-1.5 font-mono text-[10.5px] font-medium tracking-[0.08em] uppercase">
                {eyebrow}
              </div>
            ) : null}
            <h1 className="text-foreground font-heading text-[30px] leading-[1.15] font-extrabold tracking-[-0.02em]">
              {title}
            </h1>
            {subtitle ? (
              <p className="text-muted-foreground mt-[9px] max-w-[62ch] text-[14px] leading-[1.55]">
                {subtitle}
              </p>
            ) : null}
          </div>
        </div>
        {action ? <div className="shrink-0">{action}</div> : null}
      </div>
    </header>
  );
}
