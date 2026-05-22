import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { LadanLogo } from "@/components/ladan-logo";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Sign in · Ladan" };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  // Already signed in? Skip the form.
  if (await getSession()) redirect("/");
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
