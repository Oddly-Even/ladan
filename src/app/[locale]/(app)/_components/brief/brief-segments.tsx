import { Link } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { BriefSegment } from "@/lib/brief/types";

const CHIP_VARIANT = { success: "success", warning: "warning", brand: "soft" } as const;

/**
 * Renders the brief's typed segment AST. `variant` tunes link styling:
 * headline links are brand-colored key objects (no underline — the whole
 * phrase is the emphasis), body links read as normal inline links.
 */
export function BriefSegments({
  segments,
  variant = "body",
}: {
  segments: BriefSegment[];
  variant?: "headline" | "body";
}) {
  return (
    <>
      {segments.map((s, i) => {
        switch (s.kind) {
          case "text":
            return <span key={i}>{s.text}</span>;
          case "strong":
            return (
              <strong key={i} className="text-foreground font-semibold">
                {s.text}
              </strong>
            );
          case "link":
            return (
              <Link
                key={i}
                href={s.href}
                className={cn(
                  "focus-visible:ring-brand-ring rounded-sm outline-none focus-visible:ring-2",
                  variant === "headline"
                    ? "text-brand hover:text-brand-strong"
                    : "text-brand hover:text-brand-strong decoration-brand/35 font-medium underline underline-offset-[3px]",
                )}
              >
                {s.text}
              </Link>
            );
          case "chip":
            return (
              <Badge
                key={i}
                variant={CHIP_VARIANT[s.tone]}
                className="mx-[3px] inline-flex translate-y-[-1px] align-middle"
              >
                {s.text}
              </Badge>
            );
        }
      })}
    </>
  );
}
