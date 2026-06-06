import { getTranslations } from "next-intl/server";

import { Link } from "@/i18n/navigation";
import { getWorkingDraftAction } from "@/app/actions/config";

/**
 * Surfaces an unpromoted config draft across the operator UI. Config is authored
 * as a draft and only takes effect on promote (everything-is-a-draft), so this
 * is the standing "you have pending changes — review & promote" affordance that
 * links to the /config workbench. Admin-only (config is admin-only); render it
 * gated on role in the layout.
 */
export async function ConfigDraftBanner() {
  const draft = await getWorkingDraftAction();
  if (!draft) return null;
  const t = await getTranslations("Config.banner");
  return (
    <div className="flex items-center justify-between gap-3 border-b border-amber-500/30 bg-amber-500/10 px-8 py-2 text-[13px] text-amber-800 dark:text-amber-300">
      <span>{t("unpromoted", { seq: draft.seq })}</span>
      <Link href="/config" className="font-medium underline underline-offset-2">
        {t("review")}
      </Link>
    </div>
  );
}
