"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { ArrowRight } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { InlineConfirm } from "@/components/ui/inline-confirm";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import {
  cleanupModelMigrationAction,
  discardModelMigrationAction,
  getModelMigrationProgressAction,
  rollbackModelMigrationAction,
} from "@/app/actions/providers";

export type MigrationView = {
  id: string;
  fromModelName: string;
  toModelName: string;
  status: "running" | "cutover" | "cleaned" | "failed" | "rolled_back" | "discarded";
};

type Progress = { done: number; total: number; cutover: number; collections: number };

const ACTIVE: MigrationView["status"][] = ["running", "cutover"];

// Hide terminal-clean states (the target model's build is gone or moot). A
// `failed` migration stays visible so the operator can `Discard` it and reclaim
// the partial target-model build it stranded.
const HIDDEN: MigrationView["status"][] = ["cleaned", "rolled_back", "discarded"];

/**
 * Operator view of embedding-model migrations in flight. Polls progress while a
 * migration is `running`; once every collection is cut over (`cutover`) the
 * operator can roll back (revert to the old model, only while it is still
 * retained) or finish cleanup (drop the old model's vectors — irreversible). A
 * `failed` migration can be discarded to reclaim its stranded target-model build.
 */
export function ModelMigrationsPanel({ migrations }: { migrations: MigrationView[] }) {
  const t = useTranslations("Providers.migrate.panel");
  const router = useRouter();
  const refresh = useCallback(() => router.refresh(), [router]);
  const active = migrations.filter((m) => !HIDDEN.includes(m.status));
  if (active.length === 0) return null;

  return (
    <Card className="mb-5 gap-0 py-0">
      <CardHeader className="border-border bg-surface-sunken rounded-t-xl border-b py-3">
        <span className="text-[13px] font-medium tracking-[-0.005em]">{t("title")}</span>
      </CardHeader>
      <CardContent className="grid gap-3 py-3">
        {active.map((m) => (
          <MigrationRow key={m.id} migration={m} onChanged={refresh} />
        ))}
      </CardContent>
    </Card>
  );
}

function MigrationRow({
  migration,
  onChanged,
}: {
  migration: MigrationView;
  onChanged: () => void;
}) {
  const t = useTranslations("Providers.migrate.panel");
  const tCommon = useTranslations("Common");
  const [progress, setProgress] = useState<Progress | null>(null);
  const [busy, setBusy] = useState(false);
  const isActive = ACTIVE.includes(migration.status);

  // Poll progress; keep refreshing on an interval only while still running.
  useEffect(() => {
    let cancelled = false;
    const tick = async () => {
      const { migration: live, collections } = await getModelMigrationProgressAction(migration.id);
      if (cancelled) return;
      setProgress({
        done: collections.reduce((s, c) => s + c.chunksDone, 0),
        total: collections.reduce((s, c) => s + c.chunksTotal, 0),
        cutover: collections.filter((c) => c.status === "cutover").length,
        collections: collections.length,
      });
      // The badge/actions render off the server-fetched status prop; when the
      // worker advances the migration (e.g. running → cutover/failed), refresh
      // so the row re-renders without a manual reload.
      if (live.status !== migration.status) onChanged();
    };
    void tick();
    if (migration.status !== "running") return () => void (cancelled = true);
    const id = setInterval(() => void tick(), 3000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [migration.id, migration.status, onChanged]);

  function run(action: () => Promise<unknown>, okMsg: string) {
    if (busy) return;
    setBusy(true);
    void (async () => {
      try {
        await action();
        toast.success(okMsg);
        onChanged();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("actionFailed"));
      } finally {
        setBusy(false);
      }
    })();
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 text-[13px]">
      <div className="flex min-w-0 items-center gap-2">
        <span className="truncate font-medium">{migration.fromModelName}</span>
        <ArrowRight aria-hidden className="text-muted-foreground size-3.5 shrink-0" />
        <span className="truncate font-medium">{migration.toModelName}</span>
        <Badge variant="soft" className="shrink-0 text-[10px] tracking-wide uppercase">
          {t(`status.${migration.status}`)}
        </Badge>
        {progress ? (
          <span className="text-muted-foreground font-mono text-[11px]">
            {t("progress", {
              cutover: progress.cutover,
              collections: progress.collections,
              done: progress.done,
              total: progress.total,
            })}
          </span>
        ) : null}
      </div>
      {migration.status === "cutover" ? (
        <div className="flex shrink-0 items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() =>
              run(() => rollbackModelMigrationAction(migration.id), t("toastRolledBack"))
            }
          >
            {t("rollback")}
          </Button>
          <InlineConfirm
            label={t("cleanup")}
            prompt={t("cleanupConfirm")}
            confirmLabel={t("cleanup")}
            cancelLabel={tCommon("cancel")}
            onConfirm={() =>
              run(() => cleanupModelMigrationAction(migration.id), t("toastCleaned"))
            }
            variant="outline"
            size="sm"
            destructive
            disabled={busy}
          />
        </div>
      ) : null}
      {migration.status === "failed" ? (
        <div className="flex shrink-0 items-center gap-2">
          <span className="text-destructive text-[12px]">{t("failedHint")}</span>
          <InlineConfirm
            label={t("discard")}
            prompt={t("discardConfirm")}
            confirmLabel={t("discard")}
            cancelLabel={tCommon("cancel")}
            onConfirm={() =>
              run(() => discardModelMigrationAction(migration.id), t("toastDiscarded"))
            }
            variant="outline"
            size="sm"
            destructive
            disabled={busy}
          />
        </div>
      ) : null}
      {isActive && migration.status === "running" ? (
        <span className="text-muted-foreground shrink-0 text-[12px]">{t("runningHint")}</span>
      ) : null}
    </div>
  );
}
