import * as React from "react";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";

// Groups irreversible actions behind a visually distinct destructive boundary so they
// don't read identically to the benign settings cards above them. Shared by the user and
// API-key detail editors, which both end in a disable/revoke + delete pairing.
function DangerZone({
  title,
  description,
  children,
  className,
}: {
  title: React.ReactNode;
  description: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <Card className={cn("ring-destructive/25", className)}>
      <CardHeader>
        <CardTitle className="text-destructive">{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="divide-border/70 divide-y py-0">{children}</CardContent>
    </Card>
  );
}

function DangerZoneRow({
  title,
  description,
  action,
}: {
  title: React.ReactNode;
  description: React.ReactNode;
  action: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-4 py-3">
      <div className="min-w-0">
        <p className="text-sm font-medium">{title}</p>
        <p className="text-muted-foreground text-[12px]">{description}</p>
      </div>
      <div className="shrink-0">{action}</div>
    </div>
  );
}

export { DangerZone, DangerZoneRow };
