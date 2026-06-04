import { Sparkles } from "lucide-react";

/**
 * Pill marking the management MCP server — the operator control plane over MCP
 * (~85 admin tools behind discovery). A flat oxide-red (brand) fill + sparkle
 * sets it apart from the teal gateway {@link UnifiedBadge} and the soft
 * template-id badges, signalling it's the most powerful server type.
 */
export function ManagementBadge({ label }: { label: string }) {
  return (
    <span className="bg-brand text-brand-foreground inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium">
      <Sparkles className="size-3" strokeWidth={2.25} aria-hidden />
      {label}
    </span>
  );
}
