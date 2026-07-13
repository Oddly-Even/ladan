"use server";

/**
 * Read-only poll behind Morgonbriefen's mode-02 realtime row. Returns the
 * indexing aggregate + the chain's first broken link so the client can call
 * `router.refresh()` the moment either changes (progress ticks, indexing
 * finishes, an åtkomst appears → the receipt headline). Shares the exact
 * queries the facts loader uses so the two can never disagree.
 */
import { authorize } from "@/lib/auth/authz";
import { loadIndexingAggregate } from "@/lib/brief/facts";
import { loadInstanceChainState } from "@/lib/chain/chain-state";

export type BriefIndexingStatus = {
  active: boolean;
  pagesDone: number;
  pagesTotal: number | null;
  firstBroken: string | null;
};

export async function briefIndexingStatusAction(): Promise<BriefIndexingStatus> {
  await authorize();
  const [indexing, chain] = await Promise.all([loadIndexingAggregate(), loadInstanceChainState()]);
  return {
    active: indexing?.active ?? false,
    pagesDone: indexing?.pagesDone ?? 0,
    pagesTotal: indexing?.pagesTotal ?? null,
    firstBroken: chain.firstBroken,
  };
}
