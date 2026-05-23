import { getTranslations } from "next-intl/server";
import { ArrowRight, KeyRound } from "lucide-react";

import { Link } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import type { ApiKeyPublic } from "@/lib/auth/api-keys";

export async function KeysWithAccessPanel({ keys }: { keys: ApiKeyPublic[] }) {
  const t = await getTranslations("McpServers.keysWithAccess");
  const tList = await getTranslations("ApiKeys.list");

  return (
    <section className="grid gap-3">
      <div className="grid gap-1">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-base font-medium tracking-[-0.01em]">{t("title")}</h2>
          <Link
            href="/api-keys"
            className="text-foreground hover:text-brand shrink-0 text-[11px] transition-colors"
          >
            {t("manageLink")}
          </Link>
        </div>
        <p className="text-muted-foreground text-[11px] leading-snug">{t("subtitle")}</p>
      </div>

      {keys.length === 0 ? (
        <Card className="border-border-subtle border-dashed px-5 py-6">
          <div className="grid place-items-center gap-1 text-center">
            <KeyRound className="text-muted-foreground size-4" strokeWidth={1.5} />
            <span className="text-foreground text-sm font-medium">{t("emptyTitle")}</span>
            <span className="text-muted-foreground text-[12px]">{t("emptyDescription")}</span>
          </div>
        </Card>
      ) : (
        <div className="grid gap-2">
          {keys.map((k) => (
            <Link key={k.id} href={`/api-keys/${k.id}`} className="block">
              <Card interactive className="px-4 py-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="grid min-w-0 gap-0.5">
                    <span className="text-foreground truncate text-sm font-medium tracking-[-0.005em]">
                      {k.name}
                    </span>
                    <span className="text-muted-foreground font-mono text-[11px]">
                      {tList("preview", { token: k.tokenPreview })}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge variant="soft" className="font-mono text-[10px]">
                      {k.scopeKind === "all" ? t("globalBadge") : t("restrictedBadge")}
                    </Badge>
                    {k.revokedAt ? (
                      <Badge variant="outline" className="font-mono text-[10px]">
                        {tList("revoked")}
                      </Badge>
                    ) : null}
                    <ArrowRight className="text-muted-foreground size-4" strokeWidth={1.5} />
                  </div>
                </div>
              </Card>
            </Link>
          ))}
        </div>
      )}
    </section>
  );
}
