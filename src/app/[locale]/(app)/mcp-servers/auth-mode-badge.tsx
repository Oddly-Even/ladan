import { Building2, KeyRound, LockOpen, ShieldCheck } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export type AuthMode = "api_key" | "oauth" | "enterprise_oauth" | "none";

function defaultAuthModeLabel(mode: AuthMode): string {
  switch (mode) {
    case "oauth":
      return "oauth";
    case "enterprise_oauth":
      return "enterprise";
    case "none":
      return "no auth";
    case "api_key":
      return "api-key";
  }
}

function AuthModeIcon({ mode }: { mode: AuthMode }) {
  const Icon =
    mode === "oauth"
      ? ShieldCheck
      : mode === "enterprise_oauth"
        ? Building2
        : mode === "none"
          ? LockOpen
          : KeyRound;
  return <Icon aria-hidden className="size-3" strokeWidth={1.75} />;
}

export function AuthModeBadge({
  mode,
  label,
  className,
}: {
  mode: AuthMode;
  label?: string;
  className?: string;
}) {
  return (
    <Badge variant="outline" className={cn("gap-1 font-mono", className)}>
      <AuthModeIcon mode={mode} />
      <span>{label ?? defaultAuthModeLabel(mode)}</span>
    </Badge>
  );
}
