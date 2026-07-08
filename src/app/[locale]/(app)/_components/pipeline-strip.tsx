import { getTranslations } from "next-intl/server";
import { AlertTriangle, ChevronRight } from "lucide-react";

import { Link } from "@/i18n/navigation";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/**
 * The dashboard's pipeline sentence — the deployment read left-to-right along
 * the domain pipeline: connected AI tools → the knowledge spaces they reach →
 * the sources those are built on (with the needs-attention count inline). Each
 * segment is a live count linking into its plane, so the strip doubles as the
 * teaching device for the three-plane navigation.
 */
export async function PipelineStrip({
  tools,
  spaces,
  sources,
  problems,
}: {
  tools: number;
  spaces: number;
  sources: number;
  problems: number;
}) {
  const t = await getTranslations("Dashboard.pipeline");

  const segments = [
    { href: "/api-keys", label: t("tools", { count: tools }), muted: tools === 0 },
    { href: "/collections", label: t("spaces", { count: spaces }), muted: spaces === 0 },
    { href: "/sources", label: t("sources", { count: sources }), muted: sources === 0 },
  ] as const;

  return (
    <Card className="flex flex-row flex-wrap items-center gap-x-1.5 gap-y-2 px-5 py-3">
      {segments.map((segment, index) => (
        <span key={segment.href} className="flex items-center gap-1.5">
          {index > 0 ? (
            <ChevronRight aria-hidden className="text-faint size-3.5" strokeWidth={1.75} />
          ) : null}
          <Link
            href={segment.href}
            className={cn(
              "rounded-md px-1.5 py-0.5 text-[13px] underline-offset-4 transition-colors hover:underline",
              segment.muted
                ? "text-muted-foreground hover:text-foreground"
                : "text-foreground hover:text-brand font-medium",
            )}
          >
            {segment.label}
          </Link>
        </span>
      ))}
      {problems > 0 ? (
        <Link
          href="/sources?status=attention"
          className="text-warning ml-1 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[12.5px] font-medium underline-offset-4 hover:underline"
        >
          <AlertTriangle aria-hidden className="size-3.5" strokeWidth={1.75} />
          {t("problems", { count: problems })}
        </Link>
      ) : null}
    </Card>
  );
}
