import { getTranslations } from "next-intl/server";

import { ENEO_CAVEATS } from "@/lib/eneo/compatibility";
import { Card, CardContent, CardHeader } from "@/components/ui/card";

/**
 * Known caveats of the Eneo integration: the few surfaces whose behaviour
 * depends on how the Eneo side is deployed, so an operator sees up front what
 * needs checking. The everyday paths work against a released Eneo and aren't
 * listed. Data lives in src/lib/eneo/compatibility.ts.
 */
export async function CompatibilityCard() {
  const t = await getTranslations("Eneo.compat");

  return (
    <Card className="gap-0 py-0">
      <CardHeader className="border-border bg-surface-sunken rounded-t-xl border-b py-4">
        <div className="grid min-w-0 gap-1 pl-2">
          <span className="text-[14px] font-medium tracking-[-0.005em]">{t("title")}</span>
          <span className="text-muted-foreground text-[12px]">{t("subtitle")}</span>
        </div>
      </CardHeader>
      <CardContent className="py-4">
        <ul className="grid gap-2.5 pl-2">
          {ENEO_CAVEATS.map((c) => (
            <li key={c.id} className="flex gap-2.5 text-[13px] leading-snug">
              <span aria-hidden className="bg-warning mt-[6px] size-1.5 shrink-0 rounded-full" />
              <span className="text-muted-foreground">
                <span className="text-foreground font-medium">{t(`rows.${c.id}.name`)}</span> —{" "}
                {t(`rows.${c.id}.note`)}
                {c.reference ? ` (${c.reference})` : null}
              </span>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
