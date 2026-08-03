import { getTranslations } from "next-intl/server";
import { KeyRound, ShieldOff } from "lucide-react";

import { Link } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { ServiceRef } from "@/lib/services/relations";
import { ServiceChip } from "@/app/[locale]/(app)/_components/service-refs";
type AuthMode = "api_key" | "oauth" | "enterprise_oauth" | "none";

/**
 * A grant row for the endpoint panel. With no server axis, every active grant
 * carrying the `mcp` surface authenticates here — the page lists the ones whose
 * capability ceiling reaches at least one tool on this endpoint. `ceilinged`
 * says whether the grant's own collection/capability scope narrows what it sees.
 */
export type GrantOnEndpointRow = {
  id: string;
  name: string;
  tokenPreview: string;
  revoked: boolean;
  ceilinged: boolean;
  /** Owning service when the grant is a service channel. */
  service: ServiceRef | null;
};

export async function KeysWithAccessPanel({
  keys,
  authMode,
}: {
  keys: GrantOnEndpointRow[];
  authMode: AuthMode;
}) {
  const t = await getTranslations("McpServers.keysWithAccess");
  const tList = await getTranslations("ApiKeys.list");

  // `none`/`oauth` endpoints are not governed by Access grants (a grant is an
  // api_key-mode concept). Make the absence explicit rather than hiding the panel.
  if (authMode !== "api_key") {
    return (
      <section className="grid gap-3">
        <h2 className="text-base font-medium tracking-[-0.01em]">{t("title")}</h2>
        <Card className="border-border-subtle border-dashed px-5 py-6">
          <div className="grid place-items-center gap-1 text-center">
            <ShieldOff className="text-muted-foreground size-4" strokeWidth={1.5} />
            <span className="text-foreground text-sm font-medium">{t("notGovernedTitle")}</span>
            <span className="text-muted-foreground text-[12px]">
              {authMode === "oauth" || authMode === "enterprise_oauth"
                ? t("notGovernedOauth")
                : t("notGovernedPublic")}
            </span>
          </div>
        </Card>
      </section>
    );
  }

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
        <div className="border-border overflow-hidden rounded-lg border">
          <Table className="table-fixed">
            <TableHeader>
              <TableRow>
                <TableHead className="w-[42%] px-4">{t("colName")}</TableHead>
                <TableHead className="w-[33%]" truncate>
                  {t("colToken")}
                </TableHead>
                <TableHead className="w-[25%] px-4 text-right">{t("colScope")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {keys.map((k) => (
                <TableRow key={k.id}>
                  <TableCell truncate className="px-4 font-medium tracking-[-0.005em]">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <Link
                        href={`/api-keys/${k.id}`}
                        className="hover:text-brand truncate transition-colors"
                      >
                        {k.name}
                      </Link>
                      {k.service ? <ServiceChip service={k.service} anchor="channels" /> : null}
                    </span>
                  </TableCell>
                  <TableCell truncate className="text-muted-foreground font-mono text-[12px]">
                    {tList("preview", { token: k.tokenPreview })}
                  </TableCell>
                  <TableCell className="px-4 text-right">
                    <span className="inline-flex items-center gap-2">
                      <Badge variant="soft" className="font-mono text-[10px]">
                        {k.ceilinged ? t("scopedBadge") : t("unscopedBadge")}
                      </Badge>
                      {k.revoked ? (
                        <Badge variant="outline" className="font-mono text-[10px]">
                          {tList("revoked")}
                        </Badge>
                      ) : null}
                    </span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  );
}
