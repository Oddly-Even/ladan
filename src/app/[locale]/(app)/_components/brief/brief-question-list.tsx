import { getTranslations } from "next-intl/server";

import { Link } from "@/i18n/navigation";
import { cn } from "@/lib/utils";
import type { BriefSection } from "@/lib/brief/types";
import { SectionShell } from "./brief-chain-section";

/**
 * Mode 04's section: the most-asked questions over 7 days. Question left,
 * count + verdict right in mono; weak hits in warning tone. Rows deep-link
 * into the query log filtered on the question text.
 */
export async function BriefQuestionList({
  section,
}: {
  section: Extract<BriefSection, { kind: "questions" }>;
}) {
  const t = await getTranslations("Brief.operating");
  return (
    <SectionShell heading={section.heading}>
      <div className="divide-border-soft divide-y">
        {section.rows.map((row) => (
          <Link
            key={row.text}
            href={row.href}
            className="hover:bg-surface-2 focus-visible:ring-brand-ring -mx-2 flex items-baseline justify-between gap-4 rounded-md px-2 py-[11px] outline-none focus-visible:ring-2"
          >
            <span className="text-foreground truncate text-[14px]">{row.text}</span>
            <span
              className={cn(
                "shrink-0 font-mono text-[12px] tabular-nums",
                row.weak ? "text-warning" : "text-muted-foreground",
              )}
            >
              {row.count} · {row.weak ? t("questionWeak") : t("questionGood")}
            </span>
          </Link>
        ))}
      </div>
    </SectionShell>
  );
}
