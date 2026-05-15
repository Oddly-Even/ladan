import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Sign in · eneo-knowledge" };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  // Already signed in? Skip the form.
  if (await getSession()) redirect("/");
  const { next } = await searchParams;
  return (
    <main className="bg-background flex min-h-svh items-center justify-center p-4">
      <LoginForm next={next} />
    </main>
  );
}
