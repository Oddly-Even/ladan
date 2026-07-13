"use client";

import { useTranslations } from "next-intl";

import { Card } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { formatDuration } from "@/lib/format";
import type { WorkerHeartbeatRow } from "@/lib/queue/worker-heartbeat";

/** Live worker processes from the heartbeat registry. */
export function WorkersTable({ rows }: { rows: WorkerHeartbeatRow[] }) {
  const t = useTranslations("SystemStatus.workers");
  const tQueue = useTranslations("SystemStatus.queueLabel");

  return (
    <section className="grid gap-3">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-base font-medium tracking-[-0.01em]">{t("title")}</h2>
        <span className="text-muted-foreground text-[11px]">
          {t("count", { count: rows.length })}
        </span>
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
                  {t("columns.process")}
                </TableHead>
                <TableHead className="text-muted-foreground text-[11px] font-normal tracking-wide uppercase">
                  {t("columns.queue")}
                </TableHead>
                <TableHead className="text-muted-foreground text-[11px] font-normal tracking-wide uppercase">
                  {t("columns.task")}
                </TableHead>
                <TableHead className="text-muted-foreground pr-4 text-[11px] font-normal tracking-wide uppercase">
                  {t("columns.uptime")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.workerId}>
                  <TableCell className="px-4 py-3">
                    <div className="flex items-center gap-2.5">
                      <span
                        className={cn(
                          "size-2 shrink-0 rounded-full",
                          r.crashed ? "bg-destructive" : "bg-brand",
                        )}
                        aria-hidden
                      />
                      <div className="grid gap-0.5">
                        <span className="text-foreground text-[13px] font-medium">{r.role}</span>
                        <span className="text-muted-foreground font-mono text-[11px]">
                          pid {r.pid}
                        </span>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="text-muted-foreground py-3 text-[12px]">
                    {/* queue_name is a free-form DB column (workers from other
                        branches heartbeat too) — an unknown value must render
                        raw, never crash the page on a missing message. */}
                    {tQueue.has(r.queueName) ? tQueue(r.queueName) : r.queueName}
                  </TableCell>
                  <TableCell className="py-3 font-mono text-[12px]">
                    {r.crashed ? (
                      <span className="text-destructive">{t("crashed")}</span>
                    ) : (
                      <span className="text-foreground">{r.currentJob ?? t("idle")}</span>
                    )}
                  </TableCell>
                  <TableCell className="text-muted-foreground py-3 pr-4 font-mono text-[12px]">
                    {r.crashed ? "—" : formatDuration(r.uptimeMs)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
    </section>
  );
}
