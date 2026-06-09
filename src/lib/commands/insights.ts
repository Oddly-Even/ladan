/**
 * Insights (knowledge-gap) commands — shared controller for the web action
 * (`src/app/actions/insights.ts`) and the management MCP tools. Reads are gated
 * on `read Insights`; the status mutation is gated on `update Insights` (admins
 * only — editors/viewers get read). The mutation lands an audit row.
 */
import { z } from "zod";
import { withAudit } from "@/lib/audit/audited";
import type { AuthzContext } from "@/lib/auth/authz-context";
import {
  GAP_STATUSES,
  listGapClusters,
  updateGapClusterStatus,
  type GapClusterRow,
} from "@/lib/analytics/gap-clusters";
import { actorFields } from "./audit";

export const ListGapClustersShape = {
  status: z.enum(GAP_STATUSES).optional(),
  collectionId: z.uuid().optional(),
};
export const ListGapClustersSchema = z.object(ListGapClustersShape);
export type ListGapClustersInput = z.infer<typeof ListGapClustersSchema>;

export const UpdateGapStatusShape = { status: z.enum(GAP_STATUSES) };
export const UpdateGapStatusSchema = z.object(UpdateGapStatusShape);
export type UpdateGapStatusInput = z.infer<typeof UpdateGapStatusSchema>;

export function listGapClustersCommand(
  authz: AuthzContext,
  input: ListGapClustersInput = {},
): Promise<GapClusterRow[]> {
  authz.require("read", "Insights");
  return listGapClusters(input);
}

export function updateGapStatusCommand(
  authz: AuthzContext,
  id: string,
  input: UpdateGapStatusInput,
) {
  authz.require("update", "Insights");
  return withAudit(
    {
      action: "admin.gap_cluster.update",
      ...actorFields(authz),
      targetType: "gap_cluster",
      targetId: id,
      params: input,
    },
    async () => {
      const updated = await updateGapClusterStatus(id, input.status);
      if (!updated) throw new Error(`gap_cluster ${id} not found`);
      return updated;
    },
  );
}
