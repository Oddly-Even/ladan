/**
 * Run one knowledge-gap mining pass on demand.
 *
 * The mining job normally fires daily on the `eval` worker. This one-shot
 * triggers it now — useful for testing the Insights surface without waiting
 * for the schedule, or for a manual refresh after a burst of activity.
 *
 *   docker exec ladan-dev bash -lc "cd /workspace && bun run gaps:mine"
 *
 * It makes real embedding + completion calls (clustering embeds the queries;
 * labeling uses the helper-default completion model), so it needs working
 * provider credentials.
 */
import { mineGaps } from "@/lib/analytics/gap-mine";

try {
  const result = await mineGaps();
  console.log(
    `gap-mine: processed ${result.processed} signal(s), touched ${result.clustersTouched} cluster(s), pruned ${result.pruned} old row(s).`,
  );
  process.exit(0);
} catch (err) {
  console.error("gap-mine: failed", err);
  process.exit(1);
}
