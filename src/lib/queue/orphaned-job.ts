/**
 * Marks a queue job as orphaned: the DB row it was enqueued to process
 * (`crawl_run`, `eval_run`, …) no longer exists, so re-running can never
 * succeed. Worker processors catch this and ack-and-drop the job instead of
 * letting BullMQ park it in the failed set forever — a retried orphan would
 * just re-throw on the next attempt and pile up on the Systemstatus page.
 *
 * Only use this for "the work's target is gone" — genuine processing failures
 * (network, parse, DB errors) must still throw so BullMQ retries them.
 */
export class OrphanedJobError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OrphanedJobError";
  }
}
