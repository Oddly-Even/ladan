import { Sparkles } from "lucide-react";

/**
 * Pill marking the management MCP server — the operator control plane over MCP
 * (~85 admin tools behind discovery). A distinct indigo→teal gradient + sparkle
 * sets it apart from the violet gateway {@link UnifiedBadge} and the soft
 * template-id badges, signalling it's the most powerful server type.
 */
export function ManagementBadge({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-gradient-to-r from-indigo-600 via-sky-500 to-teal-400 px-2 py-0.5 text-[10px] font-medium text-white shadow-sm">
      <Sparkles className="size-3" strokeWidth={2.25} aria-hidden />
      {label}
    </span>
  );
}
