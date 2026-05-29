/**
 * Dev orchestrator: run all three BullMQ workers (crawl, file-ingest,
 * reconcile) under one process with `bun --watch`, so a single command boots
 * the whole background pipeline — no juggling three terminals.
 *
 * Each worker is an independent queue consumer, so they run as separate child
 * processes (a crash in one doesn't take the others down). Output is prefixed
 * per worker since all three share this terminal's stdout/stderr.
 *
 * Lifecycle / no zombies: `bun --watch` spawns the actual worker as a grandchild
 * and supervises it, so signalling the wrapper alone leaves the worker orphaned.
 * We therefore start each child as its own process-group leader (`detached`) and
 * signal the whole group (`process.kill(-pid, …)`), which reaches both the watch
 * wrapper and the worker. On Ctrl+C / SIGTERM, or if any child exits on its own,
 * we SIGTERM every group (graceful BullMQ drain), then SIGKILL anything still
 * alive after a grace window — no orphaned workers left behind.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";

const WORKERS = [
  { name: "crawl", entry: "src/workers/crawl.ts" },
  { name: "files", entry: "src/workers/file-ingest.ts" },
  { name: "reconcile", entry: "src/workers/reconcile.ts" },
] as const;

const GRACE_MS = 10_000;
const children = new Map<ChildProcess, string>();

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
