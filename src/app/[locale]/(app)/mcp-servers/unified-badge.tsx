import { Layers } from "lucide-react";

/**
 * Pill marking a unified ("super") MCP server — one endpoint that composes
 * several other servers' tools. A flat teal (tag) fill sets it apart from the
 * oxide management {@link ManagementBadge} and the soft template-id / tag
 * badges so a unified server is recognizable at a glance.
 */
export function UnifiedBadge({ label }: { label: string }) {
  return (
    <span className="bg-tag text-tag-foreground inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium">
      <Layers className="size-3" strokeWidth={2.25} aria-hidden />
      {label}
    </span>
  );
}
