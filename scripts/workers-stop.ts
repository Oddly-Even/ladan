/**
 * Stop every running BullMQ worker, whatever launched it — `workers:dev`, a bare
 * `worker:*:start`, or a leftover `setsid nohup` set. SIGINT first (graceful
 * BullMQ drain via each worker's handler), then SIGKILL anything still alive
 * after a grace window. Pairs with the single-consumer guard in `workers-dev.ts`
 * so a stale set can be cleared in one command instead of a hand-typed pkill.
 */
import { execFileSync } from "node:child_process";

const PATTERN = "src/workers/(crawl|file-ingest|reconcile|migrate|eval|exec)\\.ts";
const GRACE_MS = 10_000;
const POLL_MS = 250;

function findWorkerPids(): number[] {
  let out = "";
  try {
    out = execFileSync("pgrep", ["-f", PATTERN], { encoding: "utf8" });
  } catch (err) {
    // pgrep exits 1 when nothing matches; treat anything else as "can't check".
    if ((err as { status?: number }).status === 1) return [];
    return [];
  }
  return out
    .split("\n")
    .map((l) => Number(l.trim()))
    .filter((pid) => pid > 0 && pid !== process.pid);
}

function signal(pid: number, sig: NodeJS.Signals): void {
  try {
    process.kill(pid, sig);
  } catch {
    // ESRCH — already gone.
  }
}

const initial = findWorkerPids();
if (initial.length === 0) {
  console.log("[workers] no workers running");
  process.exit(0);
}

console.log(`[workers] stopping ${initial.length} worker(s): ${initial.join(", ")}`);
for (const pid of initial) signal(pid, "SIGINT");

const deadline = Date.now() + GRACE_MS;
while (Date.now() < deadline && findWorkerPids().length > 0) {
  await new Promise((r) => setTimeout(r, POLL_MS));
}

const survivors = findWorkerPids();
if (survivors.length > 0) {
  console.error(`[workers] force-killing after ${GRACE_MS}ms: ${survivors.join(", ")}`);
  for (const pid of survivors) signal(pid, "SIGKILL");
}
console.log("[workers] stopped");
