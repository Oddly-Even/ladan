import { z } from "@/lib/openapi/zod";

/**
 * Operator-supplied fields for an `eneo_connection` row. The service key is
 * write-only: required on create, optional on update (an empty value keeps the
 * stored key, since the form never re-shows it). `*Shape` exports let the web
 * action and any derived form reuse the same field definitions.
 */
export const EneoConnectionCreateShape = {
  label: z.string().min(1).max(200),
  baseUrl: z.string().url().max(2000),
  serviceKey: z.string().min(1).max(4000),
};
export const EneoConnectionCreateSchema = z.object(EneoConnectionCreateShape);
export type EneoConnectionCreate = z.infer<typeof EneoConnectionCreateSchema>;

export const EneoConnectionUpdateShape = {
  label: z.string().min(1).max(200),
  baseUrl: z.string().url().max(2000),
  /** Empty/omitted ⇒ keep the existing stored service key. */
  serviceKey: z.string().max(4000).optional(),
};
export const EneoConnectionUpdateSchema = z.object(EneoConnectionUpdateShape);
export type EneoConnectionUpdate = z.infer<typeof EneoConnectionUpdateSchema>;

/**
 * Input for pairing a connection: which Ladan MCP servers to register in Eneo
 * as native MCP tool servers, each with an optional operator-set display name
 * (omit/blank ⇒ the default `Ladan · {server name}`). The callback api_key is
 * minted restricted-scoped to exactly these servers.
 */
export const EneoPairShape = {
  servers: z
    .array(
      z.object({
        serverId: z.string().uuid(),
        /** Name registered in Eneo. Omit/blank ⇒ default branded name. */
        name: z.string().trim().min(1).max(200).optional(),
      }),
    )
    .min(1)
    .max(50),
};
export const EneoPairSchema = z.object(EneoPairShape);
export type EneoPair = z.infer<typeof EneoPairSchema>;

/**
 * Input for minting the deployment-wide provisioning key an external knowledge
 * provider (Eneo) presents to `POST /api/collections`. Optional label only — the
 * command defaults it.
 */
export const EneoProvisioningKeyMintSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
});
export type EneoProvisioningKeyMint = z.infer<typeof EneoProvisioningKeyMintSchema>;
