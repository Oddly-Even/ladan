/**
 * The job-type queues surfaced on the operator dashboard. A zero-import leaf
 * module: both the queue-health layer (`./health`) and the management MCP
 * registry reference these, and the registry sits in an import cycle with the
 * health layer (registry → command → queue/health → providers → provisioning →
 * templates → registry). Keeping the list here, with no imports, means the
 * registry's `z.enum(SURFACED_QUEUES)` resolves at module-eval regardless of
 * which side of the cycle loads first.
 */
export const SURFACED_QUEUES = ["crawl", "file-ingest", "reconcile", "migrate", "eval"] as const;
export type SurfacedQueue = (typeof SURFACED_QUEUES)[number];

export function isSurfacedQueue(name: string): name is SurfacedQueue {
  return (SURFACED_QUEUES as readonly string[]).includes(name);
}
