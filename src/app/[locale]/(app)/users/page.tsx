import type { Metadata } from "next";
import { Users as UsersIcon } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";

import { Link } from "@/i18n/navigation";
import { requireCan } from "@/lib/auth/authz";
import { listUsers } from "@/lib/auth/users";
import { Card } from "@/components/ui/card";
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
            <Link key={u.id} href={`/users/${u.id}`} className="block">
              <Card interactive className="px-5 py-4">
                <div className="grid gap-2">
                  <div className="flex items-center justify-between gap-3">
                    <div className="grid min-w-0 gap-0.5">
                      <span className="text-foreground truncate text-sm font-medium tracking-[-0.005em]">
                        {u.displayName}
                      </span>
                      <span className="text-muted-foreground font-mono text-[11px]">
                        {u.username}
                        {u.email ? ` · ${u.email}` : ""}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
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
                    </div>
                  </div>
                  <div className="text-muted-foreground font-mono text-[11px]">
                    {u.lastLoginAt
                      ? t("list.lastLogin", { date: fmt.relativeTime(u.lastLoginAt) })
                      : t("list.lastLoginNever")}
                  </div>
                </div>
              </Card>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
