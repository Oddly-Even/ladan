import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { getSession } from "@/lib/auth/session";
import { loadUserById } from "@/lib/auth/users";
import { LadanLogo } from "@/components/ladan-logo";
import { loadOperatorIdpConfig } from "@/lib/auth/oidc";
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
  searchParams: Promise<{ next?: string; error?: string }>;
}) {
  const { locale } = await params;
  const existing = await getSession();
  if (existing) {
    // Verify the user row still exists before bouncing away. Otherwise a
    // cookie that outlived its user (DB reset, operator deleted) would loop:
    // (app)/layout.tsx redirects to /login when loadUserById is null, and we'd
    // redirect right back. Server Components can't mutate cookies, so the
    // stale cookie persists — a successful login replaces it.
    const user = await loadUserById(existing.userId);
    if (user) {
      if (existing.mustChangeCredentials) {
        redirect(`/${locale}/login/change-credentials`);
      }
      redirect(`/${locale}`);
    }
  }
  const { next, error } = await searchParams;
  const idpConfigured = loadOperatorIdpConfig() !== null;

  return (
    <main className="bg-background flex min-h-svh flex-col items-center justify-center gap-6 p-4">
      <div className="text-foreground flex items-center gap-2">
        <LadanLogo size={22} />
        <span className="font-mono text-sm tracking-tight">Ladan</span>
      </div>
      <LoginForm next={next} initialError={error} idpEnabled={idpConfigured} />
    </main>
  );
}
