import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import type { Metadata } from "next";

import { PageHeader } from "@/components/ui/page-header";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { loadUserById } from "@/lib/auth/users";
import { listKnownDomainKeys, listUserDomainKeys } from "@/lib/auth/user-domains";
import { requireSession } from "@/lib/auth/session";
import { requireCan } from "@/lib/auth/authz";
import { initialsOf } from "@/lib/utils";
import { UserDetailEditor } from "./_components/user-detail-editor";
import { UserNameEditor } from "./_components/user-name-editor";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const user = await loadUserById(id);
  const t = await getTranslations("Users.page");
  return { title: user ? `${user.displayName} · ${t("title")}` : t("title") };
}

export default async function UserDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requireSession();
  // Anyone may view their OWN page (self-service profile); viewing someone
  // else's requires user-management rights. The authz check rides in the same
  // batch as the (speculative) data reads — a denial rejects the whole batch
  // before anything renders.
  const [user, tDetail, tList, fmt] = await Promise.all([
    loadUserById(id),
    getTranslations("Users.detail"),
    getTranslations("Users.list"),
    getFormatter(),
    session.userId !== id ? requireCan("manage", "User") : Promise.resolve(),
  ]);
  if (!user) notFound();
  const isSelf = session.userId === user.id;
  const [userDomains, knownDomains] = await Promise.all([
    listUserDomainKeys(user.id),
    listKnownDomainKeys(),
  ]);

  return (
    <div>
      <PageHeader
        backHref="/users"
        backLabel={tDetail("backLabel")}
        title={<UserNameEditor userId={user.id} displayName={user.displayName} />}
        media={
          <Avatar size="lg" className="rounded-md">
            <AvatarFallback className="bg-brand-muted text-foreground rounded-md text-sm font-medium tracking-tight">
              {initialsOf(user.displayName || user.username)}
            </AvatarFallback>
          </Avatar>
        }
        subtitle={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[12px]">
            <span>{user.username}</span>
            {user.email ? (
              <>
                <span aria-hidden>·</span>
                <span>{user.email}</span>
              </>
            ) : null}
            <span aria-hidden>·</span>
            <Badge variant="soft" className="font-mono text-[11px]">
              {user.source === "local" ? tList("sourceLocal") : tList("sourceIdp")}
            </Badge>
            {user.disabledAt ? (
              <>
                <span aria-hidden>·</span>
                <Badge variant="outline" className="font-mono text-[11px]">
                  {tList("disabled")}
                </Badge>
              </>
            ) : null}
            <span aria-hidden>·</span>
            <span>
              {user.lastLoginAt
                ? tList("lastLogin", { date: fmt.relativeTime(user.lastLoginAt) })
                : tList("lastLoginNever")}
            </span>
          </span>
        }
      />

      <div className="mt-5">
        <UserDetailEditor
          userId={user.id}
          username={user.username}
          email={user.email}
          role={user.role}
          source={user.source}
          disabled={user.disabledAt !== null}
          isSelf={isSelf}
          domains={userDomains}
          knownDomains={knownDomains}
        />
      </div>
    </div>
  );
}
