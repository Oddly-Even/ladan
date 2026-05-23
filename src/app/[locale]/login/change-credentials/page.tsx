import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { getSession } from "@/lib/auth/session";
import { LadanLogo } from "@/components/ladan-logo";
import { ChangeCredentialsForm } from "./form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Auth.changeCredentials");
  return { title: t("metaTitle") };
}

export default async function ChangeCredentialsPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const session = await getSession();
  if (!session) redirect(`/${locale}/login`);
  // Anyone already past the bootstrap step doesn't need this form.
  if (!session.mustChangeCredentials) redirect(`/${locale}`);

  return (
    <main className="bg-background flex min-h-svh flex-col items-center justify-center gap-6 p-4">
      <div className="text-foreground flex items-center gap-2">
        <LadanLogo size={22} />
        <span className="font-mono text-sm tracking-tight">Ladan</span>
      </div>
      <ChangeCredentialsForm />
    </main>
  );
}
