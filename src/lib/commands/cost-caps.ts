/**
 * Cost-cap commands — the transport-agnostic controller shared by the
 * /usage server actions and the management MCP tools. Reading cap status is
 * gated on `read Usage` (same gate as the /usage page); editing caps is a
 * `manage Usage` mutation and is audited.
 */
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { withAudit } from "@/lib/audit/audited";
import type { AuthzContext } from "@/lib/auth/authz-context";
import { db } from "@/lib/db/client";
import { costCap } from "@/lib/db/schema";
import { invalidateCostCapCache, listCapStatuses } from "@/lib/usage/cost-caps";
import { totalUsageCostSummary } from "@/lib/usage/summary";
import type { CostCapDeleteSchema, CostCapUpsertSchema } from "@/lib/schemas/cost-cap";
import { actorFields } from "./audit";

export async function listCostCapStatusCommand(authz: AuthzContext) {
  authz.require("read", "Usage");
  const [caps, summary] = await Promise.all([listCapStatuses(), totalUsageCostSummary()]);
  return { caps, summary };
}

export function upsertCostCapCommand(
  authz: AuthzContext,
  input: z.infer<typeof CostCapUpsertSchema>,
) {
  authz.require("manage", "Usage");
  return withAudit(
    {
      action: "admin.cost_cap.upsert",
      ...actorFields(authz),
      targetType: "cost_cap",
      targetId: `${input.scope}:${input.currency}`,
      params: { ...input },
    },
    async () => {
      const amount = input.amount.toFixed(8);
      await db
        .insert(costCap)
        .values({
          scope: input.scope,
          currency: input.currency,
          amount,
          warnAt80: input.warnAt80,
        })
        .onConflictDoUpdate({
          target: [costCap.scope, costCap.currency],
          set: {
            amount,
            warnAt80: input.warnAt80,
            updatedAt: new Date(),
          },
        });
      invalidateCostCapCache();
      return { scope: input.scope, currency: input.currency };
    },
  );
}

export function deleteCostCapCommand(
  authz: AuthzContext,
  input: z.infer<typeof CostCapDeleteSchema>,
) {
  authz.require("manage", "Usage");
  return withAudit(
    {
      action: "admin.cost_cap.delete",
      ...actorFields(authz),
      targetType: "cost_cap",
      targetId: `${input.scope}:${input.currency}`,
      params: { ...input },
    },
    async () => {
      const deleted = await db
        .delete(costCap)
        .where(and(eq(costCap.scope, input.scope), eq(costCap.currency, input.currency)))
        .returning({ scope: costCap.scope });
      invalidateCostCapCache();
      return { deleted: deleted.length > 0 };
    },
  );
}
