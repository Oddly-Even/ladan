"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";

/** Maps the API's English `error` codes (see /api/auth/login) to message keys. */
function translateApiError(
  code: string | undefined,
  status: number,
  t: ReturnType<typeof useTranslations>,
): string {
  if (code === "invalid secret") return t("errors.invalidSecret");
  if (code === "missing secret") return t("errors.missingSecret");
  return t("errors.signInFailed", { status });
}

export function LoginForm({ next }: { next?: string }) {
  const router = useRouter();
  const t = useTranslations("Auth");
  const [secret, setSecret] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ secret }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setError(translateApiError(body.error, res.status, t));
        setSubmitting(false);
        return;
      }
      router.replace(next && next.startsWith("/") ? next : "/");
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
            <Label htmlFor="secret">{t("secretLabel")}</Label>
            <Input
              id="secret"
              type="password"
              autoComplete="current-password"
              required
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
            />
          </div>
          {error ? (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          <Button type="submit" disabled={submitting || secret.length === 0}>
            {submitting ? t("submitting") : t("submit")}
          </Button>
          <p className="text-muted-foreground text-xs">
            {t.rich("roadmapNote", { code: (chunks) => <code>{chunks}</code> })}
          </p>
        </form>
      </CardContent>
    </Card>
  );
}
