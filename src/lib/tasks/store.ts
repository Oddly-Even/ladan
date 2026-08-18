/**
 * Task read-model: durable handles for long-running operations, shaped for
 * the MCP tasks extension (`io.modelcontextprotocol/tasks`) so the wire
 * implementation (post v2-SDK migration) only has to serve what this module
 * already answers.
 *
 * Design: a `task` row is identity + subject + caller bindings + TTL —
 * status is NEVER stored. Each kind registers an adapter whose `status()`
 * reads the authoritative domain state (the `uploaded_file` row, the BullMQ
 * job) and maps it to the extension's task states. Compute-on-read means a
 * task cannot drift from the operation it describes, and a crashed worker
 * needs no task-table repair pass.
 *
 * One live task per `(kind, subject_ref)`: re-starting the same operation
 * (e.g. calling `transcribe` again on the same file) returns the same
 * handle with a refreshed TTL instead of minting siblings.
 */
import { and, eq, gt, lt } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { task } from "@/lib/db/schema";

/** Default task retention — matches the session-file/workspace TTL. */
const TASK_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Time-sortable v7-style UUID (48-bit ms timestamp + random). Node's
 * `crypto.randomUUID()` is v4-only; this keeps the handle sortable for the
 * operator console without a dependency.
 */
export function uuidv7(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const ts = BigInt(Date.now());
  bytes[0] = Number((ts >> 40n) & 0xffn);
  bytes[1] = Number((ts >> 32n) & 0xffn);
  bytes[2] = Number((ts >> 24n) & 0xffn);
  bytes[3] = Number((ts >> 16n) & 0xffn);
  bytes[4] = Number((ts >> 8n) & 0xffn);
  bytes[5] = Number(ts & 0xffn);
  bytes[6] = (bytes[6]! & 0x0f) | 0x70; // version 7
  bytes[8] = (bytes[8]! & 0x3f) | 0x80; // RFC 4122 variant
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export type TaskRow = typeof task.$inferSelect;

/**
 * The extension-aligned task states. `input_required` and `cancelled` join
 * when a kind needs them (transcription has no mid-task input and no
 * cooperative cancel yet).
 */
export type TaskState = "working" | "completed" | "failed";

export type TaskStatus = {
  state: TaskState;
  /** Human-readable phase detail (e.g. "ingesting", "transcribing"). */
  detail?: string;
  /** Failure reason when state is `failed`. */
  error?: string;
};

export type TaskKindAdapter = {
  kind: string;
  /** Compute the task's current status from the authoritative domain state. */
  status(subjectRef: string): Promise<TaskStatus>;
};

const ADAPTERS = new Map<string, TaskKindAdapter>();

export function registerTaskKind(adapter: TaskKindAdapter): void {
  ADAPTERS.set(adapter.kind, adapter);
}

export type CreateTaskInput = {
  kind: string;
  subjectRef: string;
  mcpServerId?: string | null;
  apiKeyId?: string | null;
  principalKey?: string | null;
  workspaceId?: string | null;
};

/**
 * Create — or refresh — the task for `(kind, subjectRef)`. Upsert keyed on
 * the unique pair: a re-start returns the SAME handle with a fresh TTL
 * (bindings are stamped at first creation and kept).
 */
export async function createTask(input: CreateTaskInput): Promise<TaskRow> {
  const now = new Date();
  const [row] = await db
    .insert(task)
    .values({
      id: `task_${uuidv7()}`,
      kind: input.kind,
      subjectRef: input.subjectRef,
      mcpServerId: input.mcpServerId ?? null,
      apiKeyId: input.apiKeyId ?? null,
      principalKey: input.principalKey ?? null,
      workspaceId: input.workspaceId ?? null,
      ttlExpiresAt: new Date(now.getTime() + TASK_TTL_MS),
    })
    .onConflictDoUpdate({
      target: [task.kind, task.subjectRef],
      set: { updatedAt: now, ttlExpiresAt: new Date(now.getTime() + TASK_TTL_MS) },
    })
    .returning();
  if (!row) throw new Error("task upsert returned no row");
  return row;
}

/** Load a live (unexpired) task by handle. Null for unknown or expired. */
export async function loadTask(taskId: string): Promise<TaskRow | null> {
  const [row] = await db
    .select()
    .from(task)
    .where(and(eq(task.id, taskId), gt(task.ttlExpiresAt, new Date())))
    .limit(1);
  return row ?? null;
}

/**
 * Resolve a live task's status through its kind adapter. Null when the
 * handle is unknown/expired (callers answer "task not found"); throws only
 * on a kind with no registered adapter — a wiring bug, not a data state.
 */
export async function taskStatusById(
  taskId: string,
): Promise<{ task: TaskRow; status: TaskStatus } | null> {
  const row = await loadTask(taskId);
  if (!row) return null;
  const adapter = ADAPTERS.get(row.kind);
  if (!adapter) throw new Error(`no task adapter registered for kind "${row.kind}"`);
  return { task: row, status: await adapter.status(row.subjectRef) };
}

/** Reap expired tasks (called from the mcp cleanup pass). */
export async function cleanupExpiredTasks(now: Date = new Date()): Promise<number> {
  const rows = await db.delete(task).where(lt(task.ttlExpiresAt, now)).returning({ id: task.id });
  return rows.length;
}
