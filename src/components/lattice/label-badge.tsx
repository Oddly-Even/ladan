import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";

/**
 * Generic quiet outline badge for an ordered-label value (authority tier,
 * sensitivity level, model locality, …). Per-axis badges are thin wrappers that
 * resolve the localized label and pick an optional leading icon for the highest
 * rungs, so the list of mostly-default values reads as calm chrome.
 */
export function LabelBadge({
  label,
  icon,
  className,
}: {
  label: string;
  icon?: ReactNode;
  className?: string;
}) {
  return (
    <Badge variant="outline" className={className}>
      {icon}
      {label}
    </Badge>
  );
}
