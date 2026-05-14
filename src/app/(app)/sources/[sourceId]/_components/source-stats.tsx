import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { SourceStats } from "@/lib/sources/crawl-sources";

/**
 * Three stat tiles at the top of the Source detail page. Bare numbers with
 * one line of context underneath — designed to read at a glance, not as a
 * dashboard.
 */
export function SourceStatsTiles({ stats }: { stats: SourceStats }) {
  return (
    <div className="mb-6 grid gap-3 sm:grid-cols-3">
      <Tile label="Pages indexed" value={stats.totalPagesIndexed.toLocaleString()}>
        <span className="text-[11px] text-muted-foreground">
          across all runs to date
        </span>
      </Tile>
      <Tile label="Last run" value={renderLastRun(stats)}>
        {stats.lastRun ? (
          <span className="text-[11px] text-muted-foreground">
            {stats.lastRun.startedAt
              ? formatRelative(stats.lastRun.startedAt)
              : "queued"}
          </span>
        ) : (
          <span className="text-[11px] text-muted-foreground">no runs yet</span>
        )}
      </Tile>
      <Tile
        label="Runs total"
        value={stats.runsTotal.toLocaleString()}
      >
        {stats.runsFailed > 0 ? (
          <Badge variant="destructive" className="text-[10px]">
            {stats.runsFailed} failed
          </Badge>
        ) : (
          <span className="text-[11px] text-muted-foreground">
            {stats.runsTotal === 0 ? "—" : "all healthy"}
          </span>
        )}
      </Tile>
    </div>
  );
}

function Tile({
  label,
  value,
  children,
}: {
  label: string;
  value: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <Card className="grid gap-1 px-4 py-3">
      <div className="text-[11px] uppercase tracking-wide text-muted-foreground">
        {label}
      </div>
      <div className="text-[22px] font-semibold leading-7 tracking-[-0.015em] text-foreground">
        {value}
      </div>
      <div className="min-h-[16px]">{children}</div>
    </Card>
  );
}

function renderLastRun(stats: SourceStats): React.ReactNode {
  if (!stats.lastRun) return "—";
  const { status, terminationReason } = stats.lastRun;
  const label =
    status === "completed"
      ? terminationReason === "ok"
        ? "ok"
        : terminationReason ?? "completed"
      : status;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-2",
        status === "failed" && "text-destructive",
      )}
    >
      <span aria-hidden className={cn("size-2 rounded-full", statusDotClass(status))} />
      <span className="text-[18px] font-medium tracking-[-0.01em]">{label}</span>
    </span>
  );
}

function statusDotClass(status: string): string {
  switch (status) {
    case "completed":
      return "bg-success";
    case "running":
      return "bg-brand";
    case "queued":
      return "bg-muted-foreground/50";
    case "failed":
      return "bg-destructive";
    default:
      return "bg-muted-foreground/40";
  }
}

function formatRelative(date: Date): string {
  const ms = Date.now() - new Date(date).getTime();
  const min = Math.floor(ms / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min}m ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return `${d}d ago`;
}
