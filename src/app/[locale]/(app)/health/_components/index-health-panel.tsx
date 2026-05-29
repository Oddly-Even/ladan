"use client";

import { useTransition } from "react";
import { useRouter } from "@/i18n/navigation";
import { toast } from "sonner";
import { RefreshCcw } from "lucide-react";
import { useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { syncAllIndexesAction, syncCollectionIndexAction } from "@/app/actions/index-health";
import type { IndexHealthRow } from "@/lib/health/index-health";

export function IndexHealthPanel({ rows }: { rows: IndexHealthRow[] }) {
  const t = useTranslations("Health.index");
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function run(action: () => Promise<unknown>, okMessage: string) {
    startTransition(async () => {
      try {
        await action();
        toast.success(okMessage);
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    });
  }

  return (
    <div className="grid gap-3 pt-1">
      <div className="flex items-baseline justify-between gap-2">
        <div>
          <h2 className="text-base font-medium tracking-[-0.01em]">{t("title")}</h2>
          <p className="text-muted-foreground text-[11px]">{t("subtitle")}</p>
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={pending || rows.length === 0}
          onClick={() => run(() => syncAllIndexesAction(), t("syncAllDone"))}
        >
          <RefreshCcw className="size-3.5" strokeWidth={1.5} />
          {t("syncAll")}
        </Button>
      </div>

      {rows.length === 0 ? (
        <Card className="px-4 py-8 text-center">
          <p className="text-muted-foreground text-[12px]">{t("empty")}</p>
        </Card>
      ) : (
        <Card className="overflow-hidden p-0">
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="text-muted-foreground px-4 text-[11px] font-normal tracking-wide uppercase">
                  {t("columns.collection")}
                </TableHead>
                <TableHead className="text-muted-foreground text-[11px] font-normal tracking-wide uppercase">
                  {t("columns.model")}
                </TableHead>
                <TableHead className="text-muted-foreground text-[11px] font-normal tracking-wide uppercase">
                  {t("columns.indexes")}
                </TableHead>
                <TableHead className="text-muted-foreground pr-4 text-right text-[11px] font-normal tracking-wide uppercase">
                  {t("columns.actions")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.collectionId}>
                  <TableCell className="px-4 py-2">
                    <div className="text-foreground text-[13px]">{row.name}</div>
                    <div className="text-muted-foreground font-mono text-[11px]">{row.slug}</div>
                  </TableCell>
                  <TableCell className="text-muted-foreground py-2 font-mono text-[11px]">
                    {row.modelName} · {row.dim}d
                  </TableCell>
                  <TableCell className="py-2">
                    <div className="flex flex-wrap gap-1">
                      {row.types.map((ty) => (
                        <Badge
                          key={ty.type}
                          variant={ty.exists ? "secondary" : "outline"}
                          className={ty.exists ? undefined : "text-muted-foreground"}
                        >
                          {t(`types.${ty.type}`)}: {ty.rowCount}
                        </Badge>
                      ))}
                      {row.indexedChunks === 0 ? (
                        <Badge variant="warning">{t("notIndexed")}</Badge>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell className="py-2 pr-4 text-right">
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={pending}
                      onClick={() =>
                        run(() => syncCollectionIndexAction(row.collectionId), t("syncOneDone"))
                      }
                    >
                      <RefreshCcw className="size-3.5" strokeWidth={1.5} />
                      {t("sync")}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
    </div>
  );
}
