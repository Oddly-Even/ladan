import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { getSession } from "@/lib/auth/session";
import { LadanLogo } from "@/components/ladan-logo";
import { LoginForm } from "./login-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Auth");
  return { title: t("metaTitle") };
}

export default async function LoginPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ next?: string }>;
}) {
  const { locale } = await params;
  // Already signed in? Skip the form.
  if (await getSession()) redirect(`/${locale}`);
  const { next } = await searchParams;
  return (
    <main className="bg-background flex min-h-svh flex-col items-center justify-center gap-6 p-4">
      <div className="text-foreground flex items-center gap-2">
        <LadanLogo size={22} />
        <span className="font-mono text-sm tracking-tight">Ladan</span>
      </div>
      <LoginForm next={next} />
    </main>
  );
}
