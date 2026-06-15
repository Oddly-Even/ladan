import { getTranslations } from "next-intl/server";

import { Link } from "@/i18n/navigation";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { ApiKeyPublic } from "@/lib/auth/api-keys";

/**
 * Duplication lineage for a grant: the source it was copied from (when it is a
 * copy) and every copy made from it. Renders nothing for a standalone grant, so
 * the Settings tab only grows the section when there's a family to show.
 */
export async function ApiKeyRelationCard({
  related,
}: {
  related: { parent: ApiKeyPublic | null; copies: ApiKeyPublic[] };
}) {
  if (!related.parent && related.copies.length === 0) return null;
  const t = await getTranslations("ApiKeys.detail");
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("relationTitle")}</CardTitle>
        <CardDescription>{t("relationSubtitle")}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 text-sm">
        {related.parent ? (
          <div>
            <span className="text-muted-foreground">{t("relationCopiedFrom")} </span>
            <Link href={`/api-keys/${related.parent.id}`} className="text-brand hover:underline">
              {related.parent.name}
            </Link>
          </div>
        ) : null}
        {related.copies.length > 0 ? (
          <div className="grid gap-1.5">
            <span className="text-muted-foreground">
              {t("relationCopies", { count: related.copies.length })}
            </span>
            <ul className="grid gap-1">
              {related.copies.map((c) => (
                <li key={c.id}>
                  <Link href={`/api-keys/${c.id}`} className="text-brand hover:underline">
                    {c.name}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
