import { Paperclip } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

/**
 * Operator badge shown on servers that accept file uploads. The capability is
 * *derived* from the server's materialized tool kinds (it exposes a file-intake
 * tool) — there is no stored toggle. The label is passed in so the parent
 * server component owns translation (mirrors `AuthModeBadge`).
 */
export function FileUploadBadge({ label, className }: { label: string; className?: string }) {
  return (
    <Badge variant="outline" className={cn("gap-1 font-mono", className)}>
      <Paperclip aria-hidden className="size-3" strokeWidth={1.75} />
      <span>{label}</span>
    </Badge>
  );
}
