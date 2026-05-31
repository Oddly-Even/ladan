import type { Metadata } from "next";
import { Users as UsersIcon } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";

import { Link } from "@/i18n/navigation";
import { requireCan } from "@/lib/auth/authz";
import { listUsers } from "@/lib/auth/users";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { NewUserDialog } from "./new-user-dialog";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Users.page");
  return { title: t("metaTitle") };
}

export default async function UsersPage() {
  await requireCan("manage", "User");
  const t = await getTranslations("Users");
  const tRoles = await getTranslations("Roles");
  const fmt = await getFormatter();
  const users = await listUsers();

  return (
    <div>
      <PageHeader
        title={t("page.title")}
        subtitle={t("page.subtitle")}
        action={<NewUserDialog />}
      />

      {users.length === 0 ? (
        <EmptyState
          icon={<UsersIcon className="size-5" strokeWidth={1.5} />}
          title={t("empty.title")}
          description={t("empty.subtitle")}
        />
      ) : (
        <div className="grid gap-3">
          {users.map((u) => (
            <Item
              key={u.id}
              variant="outline"
              interactive
              render={<Link href={`/users/${u.id}`} />}
            >
              <ItemContent className="gap-2">
                <div className="grid min-w-0 gap-0.5">
                  <ItemTitle className="text-foreground line-clamp-none block w-auto min-w-0 truncate tracking-[-0.005em]">
                    {u.displayName}
                  </ItemTitle>
                  <ItemDescription className="line-clamp-1 font-mono text-[11px]">
                    {u.username}
                    {u.email ? ` · ${u.email}` : ""}
                  </ItemDescription>
                </div>
                <div className="text-muted-foreground font-mono text-[11px]">
                  {u.lastLoginAt
                    ? t("list.lastLogin", { date: fmt.relativeTime(u.lastLoginAt) })
                    : t("list.lastLoginNever")}
                </div>
              </ItemContent>
              <ItemActions className="self-start">
                <Badge variant="soft" className="font-mono text-[10px]">
                  {tRoles(u.role)}
                </Badge>
                <Badge variant="soft" className="font-mono text-[10px]">
                  {u.source === "local" ? t("list.sourceLocal") : t("list.sourceIdp")}
                </Badge>
                {u.disabledAt ? (
                  <Badge variant="outline" className="font-mono text-[10px]">
                    {t("list.disabled")}
                  </Badge>
                ) : null}
                {u.mustChangeCredentials ? (
                  <Badge variant="outline" className="font-mono text-[10px]">
                    {t("list.mustChange")}
                  </Badge>
                ) : null}
              </ItemActions>
            </Item>
          ))}
        </div>
      )}
    </div>
  );
}
