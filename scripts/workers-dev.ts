/**
 * Dev orchestrator: run all six BullMQ workers (crawl, file-ingest,
 * reconcile, migrate, eval, exec) under one process with `bun --watch`, so a
 * single command boots the whole background pipeline — no juggling six terminals.
 *
 * Each worker is an independent queue consumer, so they run as separate child
 * processes (a crash in one doesn't take the others down). Output is prefixed
 * per worker since all three share this terminal's stdout/stderr.
 *
 * Lifecycle / no zombies: each child is started as its own process-group leader
 * (`detached`) so we can signal the whole group (`process.kill(-pid, …)`) — this
 * covers any subprocesses a worker spawns (crawlee, esbuild) even though current
 * `bun --watch` reloads in place (same PID, no grandchild). On Ctrl+C / SIGTERM,
 * or if any child exits on its own, we SIGTERM every group (graceful BullMQ
 * drain), then SIGKILL anything still alive after a grace window — no orphans.
 *
 * Single-consumer guard: before spawning, we refuse to start if another worker
 * process is already running. A leftover set (e.g. from an ad-hoc
 * `worker:*:start` launch, or a previous `setsid nohup workers:dev`) would
 * otherwise double-consume the queue — and if it predates a migration, run
 * stale code against the new schema. That exact footgun has bitten us.
 */
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";

const WORKERS = [
  { name: "crawl", entry: "src/workers/crawl.ts" },
  { name: "files", entry: "src/workers/file-ingest.ts" },
  { name: "reconcile", entry: "src/workers/reconcile.ts" },
  { name: "migrate", entry: "src/workers/migrate.ts" },
  { name: "eval", entry: "src/workers/eval.ts" },
  { name: "exec", entry: "src/workers/exec.ts" },
] as const;

const GRACE_MS = 10_000;
const children = new Map<ChildProcess, string>();

/**
 * Abort if any worker is already running (under any launcher), so we never add a
 * second consumer to the queue. Matches the worker entry paths against the full
 * command line, excluding our own PID. pgrep absence (non-Linux) → skip silently.
 */
function assertNoExistingWorkers(): void {
  const pattern = "src/workers/(crawl|file-ingest|reconcile|migrate|eval|exec)\\.ts";
  let out = "";
  try {
    out = execFileSync("pgrep", ["-af", pattern], { encoding: "utf8" });
  } catch (err) {
    // pgrep exits 1 when nothing matches — the clean case. Anything else
    // (pgrep missing) we treat as "can't check" and proceed.
    if ((err as { status?: number }).status === 1) return;
    return;
  }
  const lines = out
    .split("\n")
    .filter(Boolean)
    .filter((l) => Number(l.split(/\s+/)[0]) !== process.pid);
  if (lines.length === 0) return;
  console.error(
    "[workers] refusing to start — worker processes already running:\n" +
      lines.map((l) => `  ${l}`).join("\n") +
      "\n[workers] stop them first (e.g. `pkill -INT -f '" +
      pattern +
      "'`) then retry.",
  );
  process.exit(1);
}

assertNoExistingWorkers();

function prefix(name: string, stream: NodeJS.ReadableStream, sink: NodeJS.WriteStream): void {
  const rl = createInterface({ input: stream });
  rl.on("line", (line) => sink.write(`[${name}] ${line}\n`));
}

/** Signal a child's entire process group; ignore if it's already gone. */
function signalGroup(child: ChildProcess, sig: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, sig);
  } catch {
    // ESRCH — group already exited.
  }
}

for (const { name, entry } of WORKERS) {
  const child = spawn("bun", ["--watch", entry], {
    stdio: ["inherit", "pipe", "pipe"],
    detached: true, // own process group, so we can signal the watch wrapper + worker together
  });
  children.set(child, name);
  if (child.stdout) prefix(name, child.stdout, process.stdout);
  if (child.stderr) prefix(name, child.stderr, process.stderr);

  child.on("exit", (code, signal) => {
    children.delete(child);
    // A child going down on its own means the dev pipeline is broken — tear
    // everything else down rather than limp along with a partial set.
    if (!shuttingDown) {
      console.error(`[workers] ${name} exited (code=${code} signal=${signal}); stopping all`);
      void shutdown(code ?? 1);
    }
  });
  child.on("error", (err) => {
    console.error(`[workers] ${name} failed to start:`, err);
    void shutdown(1);
  });
}

let shuttingDown = false;
async function shutdown(code: number): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;

  const pending = [...children.keys()];
  for (const child of pending) signalGroup(child, "SIGTERM");

  // Wait for graceful exits, but don't hang forever on a stuck worker.
  await Promise.race([
    Promise.all(
      pending.map(
        (child) =>
          new Promise<void>((resolve) =>
            child.exitCode === null && child.signalCode === null
              ? child.once("exit", () => resolve())
              : resolve(),
          ),
      ),
    ),
    new Promise<void>((resolve) => setTimeout(resolve, GRACE_MS)),
  ]);

  // Anything still alive after the grace window gets a hard kill.
  for (const child of children.keys()) signalGroup(child, "SIGKILL");
  process.exit(code);
}

process.on("SIGINT", () => void shutdown(0));
process.on("SIGTERM", () => void shutdown(0));
