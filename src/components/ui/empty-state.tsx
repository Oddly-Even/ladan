import { cn } from "@/lib/utils";

/**
 * Empty-state block for pages or panels that have no data yet.
 *
 *           ╭─────╮
 *           │ ▤▤▤ │     icon (lucide) in a circular surface-1 badge
 *           ╰─────╯
 *
 *        Title (font-medium)
 *
 *      One-or-two-line body in muted-foreground, max-w-md
 *
 *           [Primary CTA]    Secondary →
 */
export function EmptyState({
  icon,
  title,
  description,
  primaryAction,
  secondaryAction,
  size = "default",
  className,
}: {
  icon?: React.ReactNode;
  title: string;
  description?: React.ReactNode;
  primaryAction?: React.ReactNode;
  secondaryAction?: React.ReactNode;
  size?: "default" | "sm";
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center text-center",
        size === "default" ? "py-16" : "py-8",
        className,
      )}
    >
      {icon ? (
        <div
          className={cn(
            "mb-5 flex items-center justify-center rounded-full bg-surface-1 ring-1 ring-foreground/10 text-muted-foreground",
            size === "default" ? "size-12" : "size-9",
          )}
        >
          {icon}
        </div>
      ) : null}
      <h2
        className={cn(
          "font-medium tracking-[-0.01em] text-foreground",
          size === "default" ? "text-base" : "text-[14px]",
        )}
      >
        {title}
      </h2>
      {description ? (
        <p
          className={cn(
            "mt-2 max-w-md text-muted-foreground",
            size === "default" ? "text-[13px] leading-5" : "text-xs leading-[18px]",
          )}
        >
          {description}
        </p>
      ) : null}
      {primaryAction || secondaryAction ? (
        <div className="mt-5 flex items-center gap-3">
          {primaryAction}
          {secondaryAction}
        </div>
      ) : null}
    </div>
  );
}
