import { Radar } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { Link } from "@/i18n/navigation";
import { Callout } from "@/components/ui/callout";

/**
 * Shown on /insights and /insights/queries while the query-tracking opt-in is
 * off: existing rows may still render, but no NEW questions are being logged —
 * without this the pages just look mysteriously frozen.
 */
export async function TrackingOffNotice() {
  const t = await getTranslations("Insights.trackingOff");
  return (
    <Callout variant="info" icon={<Radar />} title={t("title")} className="mb-4">
      {t("body")}{" "}
      <Link
        href="/settings"
        className="text-brand hover:text-brand-strong focus-visible:ring-brand-ring rounded-sm font-medium outline-none focus-visible:ring-2"
      >
        {t("cta")}
      </Link>
    </Callout>
  );
}
