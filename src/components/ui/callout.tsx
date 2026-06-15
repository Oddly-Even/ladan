import { cn } from "@/lib/utils";

/**
 * A fenced-off block that explains a precondition or guards a sensitive area.
 * Leads with an icon + title, then a body indented under the title.
 *
 *   - "danger": destructive-toned surround. Use to fence privileged controls
 *     (admin-granting toggles) so they read as a deliberate, weighty choice.
 *   - "warning": amber surround. Use for a precondition that blocks a next step
 *     ("reference set incomplete — N questions lack expected sources").
 *   - "info": quiet surface surround. Use to explain why a control is dormant
 *     or what has to be true first ("no OAuth endpoint backs this yet").
 *
 * Distinct from `Alert` (a transient inline notice): a Callout is a permanent
 * piece of page structure that frames the controls beside it.
 */
export function Callout({
  variant = "info",
  icon,
  title,
  children,
  className,
}: {
  variant?: "info" | "warning" | "danger";
  icon?: React.ReactNode;
  title: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "rounded-xl border px-[18px] py-[15px]",
        variant === "danger"
          ? "border-destructive/30 bg-destructive-muted"
          : variant === "warning"
            ? "border-warning/30 bg-warning-muted"
            : "bg-surface-2 border-border",
        className,
      )}
    >
      <div
        className={cn(
          "flex items-center gap-2 text-[13.5px] font-semibold",
          variant === "danger"
            ? "text-destructive"
            : variant === "warning"
              ? "text-warning"
              : "text-foreground",
        )}
      >
        {icon ? (
          <span className="flex size-4 shrink-0 items-center justify-center [&>svg]:size-4">
            {icon}
          </span>
        ) : null}
        {title}
      </div>
      {children ? (
        <div className={cn("text-fg-2 mt-1.5 text-[13px] leading-[1.5]", icon && "ml-6")}>
          {children}
        </div>
      ) : null}
    </div>
  );
}
