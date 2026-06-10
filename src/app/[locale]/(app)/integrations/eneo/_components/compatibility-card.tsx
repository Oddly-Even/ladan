import { getTranslations } from "next-intl/server";

import { ENEO_COMPATIBILITY } from "@/lib/eneo/compatibility";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";

/**
 * Static "works today vs experimental" matrix for the Eneo integration
 * surfaces, so an operator exploring this page sees up front which parts run
 * against a released Eneo and which depend on unreleased Eneo support. Data
 * lives in src/lib/eneo/compatibility.ts.
 */
export async function CompatibilityCard() {
  const t = await getTranslations("Eneo.compat");

  return (
    <Card className="gap-0 py-0">
      <CardHeader className="border-border bg-surface-sunken flex flex-row items-center justify-between gap-3 rounded-t-xl border-b py-4">
        <div className="grid min-w-0 gap-1 pl-2">
          <span className="text-[14px] font-medium tracking-[-0.005em]">{t("title")}</span>
          <span className="text-muted-foreground text-[12px]">{t("subtitle")}</span>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-2 py-4">
        {ENEO_COMPATIBILITY.map((row) => (
          <div
            key={row.id}
            className="border-border flex items-center justify-between gap-3 rounded-lg border px-3 py-2"
          >
            <div className="grid min-w-0 gap-0.5">
              <span className="text-[13px] font-medium">{t(`rows.${row.id}.name`)}</span>
              <span className="text-muted-foreground text-[11px] leading-snug">
                {t(`rows.${row.id}.note`)}
                {row.reference ? ` (${row.reference})` : null}
              </span>
            </div>
            <Badge
              variant={row.status === "works" ? "success" : "warning"}
              className="shrink-0 text-[10px]"
            >
              {row.status === "works" ? t("statusWorks") : t("statusExperimental")}
            </Badge>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
