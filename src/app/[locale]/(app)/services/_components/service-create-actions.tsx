/**
 * ONE create path for services: the full-page builder at /services/new. The
 * builder persists a draft after its first step and resumes from persisted
 * state, so it replaces both the old modal wizard and the blank dialog. The
 * CTA is always visible — AI helpers and integrations are checked inside the
 * journey, never as a prerequisite for starting it.
 */
import { Plus } from "lucide-react";
import { useTranslations } from "next-intl";

import { Link } from "@/i18n/navigation";
import { buttonVariants } from "@/components/ui/button";

export function ServiceCreateActions({
  /**
   * Surfaces where an unfinished service is already on screen pass `outline`
   * so the page's filled button never outranks that service's own next step.
   */
  variant = "default",
}: {
  variant?: "default" | "outline";
} = {}) {
  const t = useTranslations("Services");
  return (
    <Link href="/services/new" className={buttonVariants({ variant })}>
      <Plus className="size-4" aria-hidden />
      {t("buildService")}
    </Link>
  );
}
