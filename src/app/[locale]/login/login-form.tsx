"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";

function translateApiError(
  code: string | undefined,
  status: number,
  t: ReturnType<typeof useTranslations>,
): string {
  if (code === "invalid_credentials") return t("errors.invalidCredentials");
  if (code === "missing_fields") return t("errors.missingFields");
  if (code === "too_many_attempts") return t("errors.tooManyAttempts");
  return t("errors.signInFailed", { status });
}

function translateRedirectError(
  code: string | undefined,
  t: ReturnType<typeof useTranslations>,
): string | null {
  if (!code) return null;
  if (code === "idp_not_configured") return t("errors.idpNotConfigured");
  if (code === "idp_callback_failed") return t("errors.idpCallbackFailed");
  if (code === "scope_missing") return t("errors.scopeMissing", { scope: "ladan:admin" });
  return null;
}

export function LoginForm({
  next,
  initialError,
  idpEnabled,
}: {
  next?: string;
  initialError?: string;
  idpEnabled: boolean;
}) {
  const router = useRouter();
  const t = useTranslations("Auth");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(translateRedirectError(initialError, t));
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setError(translateApiError(body.error, res.status, t));
        setSubmitting(false);
        return;
      }
      const body = (await res.json().catch(() => ({}))) as { mustChangeCredentials?: boolean };
      if (body.mustChangeCredentials) {
        router.replace("/login/change-credentials");
      } else {
        // In-app paths only: a protocol-relative "//evil.com" (or "/\evil.com",
        // which browsers normalize the same way) also passes startsWith("/"),
        // and would turn ?next= into an open redirect off-origin.
        const safeNext =
          next && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\")
            ? next
            : "/";
        router.replace(safeNext);
      }
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("errors.network"));
      setSubmitting(false);
    }
  }

  return (
    <Card className="w-full max-w-sm">
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={onSubmit} className="grid gap-4">
          <div className="grid gap-2">
            <Label htmlFor="username">{t("usernameLabel")}</Label>
            <Input
              id="username"
              type="text"
              autoComplete="username"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="password">{t("passwordLabel")}</Label>
            <Input
              id="password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          {error ? (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          <Button type="submit" disabled={submitting || !username || !password}>
            {submitting ? t("signingIn") : t("signIn")}
          </Button>
          {idpEnabled ? (
            <>
              <div className="border-border-subtle border-t" />
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  window.location.href = "/api/auth/oidc/start";
                }}
              >
                {t("idpSignIn")}
              </Button>
              <p className="text-muted-foreground text-xs">
                {t("idpDescription", { scope: "ladan:admin" })}
              </p>
            </>
          ) : null}
          <p className="text-muted-foreground text-xs">
            {t.rich("bootstrapNote", { code: (chunks) => <code>{chunks}</code> })}
          </p>
        </form>
      </CardContent>
    </Card>
  );
}
