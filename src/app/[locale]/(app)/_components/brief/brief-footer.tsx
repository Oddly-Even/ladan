import { ArrowRight } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { Link } from "@/i18n/navigation";
import { StatusBadge } from "@/components/ui/status-badge";
import type { BriefModel } from "@/lib/brief/types";

/**
 * The quiet status footer — drift/skydd/kostnad as dot badges plus
 * "Hela läget →". Always calm: deviations were already lifted into the brief
 * body by the composer; the footer only states the standing facts.
 */
export async function BriefFooter({ footer }: { footer: BriefModel["footer"] }) {
  const t = await getTranslations("Brief.footer");
  return (
    <footer className="border-border-subtle flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t pt-4">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5">
        {footer.dots.map((dot) => (
          <StatusBadge key={dot.key} tone={dot.tone} appearance="dot" className="text-[12px]">
            {dot.label}
          </StatusBadge>
        ))}
      </div>
      {footer.statusHref ? (
        <Link
          href={footer.statusHref}
          className="text-muted-foreground hover:text-foreground focus-visible:ring-brand-ring inline-flex items-center gap-1 rounded-sm text-[12px] transition-colors outline-none focus-visible:ring-2"
        >
          {t("statusLink")}
          <ArrowRight className="size-3.5" strokeWidth={1.75} aria-hidden />
        </Link>
      ) : null}
    </footer>
  );
}
