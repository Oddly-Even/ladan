"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";

const MIN_PASSWORD = 12;

function translateApiError(
  code: string | undefined,
  t: ReturnType<typeof useTranslations>,
): string {
  if (code === "password_too_short") return t("errors.passwordTooShort");
  if (code === "username_taken") return t("errors.usernameTaken");
  if (code === "still_default_username") return t("errors.stillDefaultUsername");
  if (code === "missing_fields") return t("errors.missingFields");
  return t("errors.signInFailed", { status: 0 });
}

export function ChangeCredentialsForm() {
  const router = useRouter();
  const t = useTranslations("Auth");
  const tChange = useTranslations("Auth.changeCredentials");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (password.length < MIN_PASSWORD) {
      setError(t("errors.passwordTooShort"));
      return;
    }
    if (password !== confirm) {
      setError(t("errors.passwordMismatch"));
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch("/api/auth/change-credentials", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ newUsername: username, newPassword: password }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setError(translateApiError(body.error, t));
        setSubmitting(false);
        return;
      }
      router.replace("/");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("errors.network"));
      setSubmitting(false);
    }
  }

  return (
    <Card className="w-full max-w-sm">
      <CardHeader>
        <CardTitle>{tChange("title")}</CardTitle>
        <CardDescription>{tChange("description")}</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={onSubmit} className="grid gap-4">
          <div className="grid gap-2">
            <Label htmlFor="cc-username">{tChange("newUsernameLabel")}</Label>
            <Input
              id="cc-username"
              type="text"
              autoComplete="username"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="cc-password">{tChange("newPasswordLabel")}</Label>
            <Input
              id="cc-password"
              type="password"
              autoComplete="new-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <p className="text-muted-foreground text-[11px]">{tChange("passwordRule")}</p>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="cc-confirm">{tChange("confirmPasswordLabel")}</Label>
            <Input
              id="cc-confirm"
              type="password"
              autoComplete="new-password"
              required
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
            />
          </div>
          {error ? (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          <Button type="submit" disabled={submitting || !username || !password}>
            {submitting ? tChange("saving") : tChange("submit")}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
