"use client";

import { useEffect, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { getApiKeyDataSourcesAction, setApiKeyDataSourcesAction } from "@/app/actions/api-keys";
import { listPushSourcesAction } from "@/app/actions/sources";

type PushSourceOption = { id: string; name: string; collectionName: string };

export function ApiKeyPushSourcesCard({ apiKeyId }: { apiKeyId: string }) {
  const t = useTranslations("ApiKeys.pushScope");
  const router = useRouter();
  const [isSaving, startSaving] = useTransition();
  const [loading, setLoading] = useState(true);
  const [sources, setSources] = useState<PushSourceOption[]>([]);
  const [granted, setGranted] = useState<Set<string>>(new Set());

  useEffect(() => {
    let active = true;
    void Promise.all([listPushSourcesAction(), getApiKeyDataSourcesAction(apiKeyId)]).then(
      ([all, current]) => {
        if (!active) return;
        setSources(all.map((s) => ({ id: s.id, name: s.name, collectionName: s.collectionName })));
        setGranted(new Set(current));
        setLoading(false);
      },
    );
    return () => {
      active = false;
    };
  }, [apiKeyId]);

  function toggle(id: string, checked: boolean) {
    setGranted((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function onSave() {
    startSaving(async () => {
      try {
        await setApiKeyDataSourcesAction(apiKeyId, [...granted]);
        toast.success(t("saved"));
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("error"));
      }
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent>
        {loading ? (
          <div className="grid gap-2">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
          </div>
        ) : sources.length === 0 ? (
          <p className="text-muted-foreground text-[13px]">{t("empty")}</p>
        ) : (
          <ul className="grid gap-1">
            {sources.map((s) => (
              <li key={s.id}>
                <label className="hover:bg-muted/50 flex cursor-pointer items-center gap-3 rounded-md px-2 py-1.5">
                  <Checkbox
                    checked={granted.has(s.id)}
                    onCheckedChange={(checked) => toggle(s.id, checked === true)}
                  />
                  <span className="grid min-w-0 gap-0.5">
                    <span className="text-foreground truncate text-[13px]">{s.name}</span>
                    <span className="text-muted-foreground truncate text-[11px]">
                      {s.collectionName}
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
      <CardFooter>
        <Button size="sm" onClick={onSave} disabled={isSaving || loading}>
          {t("save")}
        </Button>
      </CardFooter>
    </Card>
  );
}
