/**
 * Collapsed accordion for rows tagged `externallyManaged = true`. The list
 * pages on Collections and MCP servers split rendering into "operator-owned"
 * (top-level) and "externally managed" (this section), which keeps the
 * top-level scannable as eneo or other integrations provision per-tenant
 * resources.
 *
 * Default collapsed. Native `<details>` for zero-dep + a11y; keyboard
 * disclosure semantics come for free.
 */
import { ChevronRight, Link as LinkIcon } from "lucide-react";

export function ExternallyManagedSection({
  count,
  label,
  children,
}: {
  count: number;
  /** e.g. "collection" / "MCP server" — singularized; we pluralize here. */
  label: string;
  children: React.ReactNode;
}) {
  if (count === 0) return null;
  const plural = count === 1 ? label : `${label}s`;

  return (
    <details className="group/em mt-6">
      <summary
        className="text-muted-foreground hover:text-foreground flex cursor-pointer list-none items-center gap-2 text-[13px] transition-colors select-none [&::-webkit-details-marker]:hidden"
        aria-label={`Show ${count} externally-managed ${plural}`}
      >
        <ChevronRight
          aria-hidden
          className="size-4 transition-transform duration-150 group-open/em:rotate-90"
          strokeWidth={1.75}
        />
        <LinkIcon aria-hidden className="size-3.5" strokeWidth={1.75} />
        <span>
          {count} externally-managed {plural}
        </span>
      </summary>
      <div className="mt-3 grid gap-3">{children}</div>
    </details>
  );
}
