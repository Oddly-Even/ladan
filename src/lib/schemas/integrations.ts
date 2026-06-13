import { z } from "@/lib/openapi/zod";
import { CollectionSlugSchema } from "./collection";

/**
 * Shared input for "expose a knowledge space to a downstream chat integration".
 * Identical shape for both the OpenWebUI and Eneo expose commands — each binds
 * one collection's paired knowledge endpoint into one configured connection.
 * `*Shape` is reused by the two management MCP ops' `inputSchema` and the two
 * web actions; the commands themselves stay integration-specific (OpenWebUI and
 * Eneo pairing are bespoke parallel modules).
 */
export const ExposeCollectionToIntegrationShape = {
  collectionSlug: CollectionSlugSchema,
  connectionId: z.string().uuid(),
};
export const ExposeCollectionToIntegrationSchema = z.object(ExposeCollectionToIntegrationShape);
export type ExposeCollectionToIntegration = z.infer<typeof ExposeCollectionToIntegrationSchema>;
