import { Layers } from "lucide-react";

/**
 * Pill marking a unified ("super") MCP server — one endpoint that composes
 * several other servers' tools. A gradient sets it apart from the soft
 * template-id / tag badges so a unified server is recognizable at a glance.
 */
export function UnifiedBadge({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-gradient-to-r from-indigo-500 via-violet-500 to-fuchsia-500 px-2 py-0.5 text-[10px] font-medium text-white shadow-sm">
      <Layers className="size-3" strokeWidth={2.25} aria-hidden />
      {label}
    </span>
  );
}
