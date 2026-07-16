import { z } from "@/lib/openapi/zod";

/** Same slug grammar as collections — lowercase kebab, no edge hyphens. */
export const ServiceSlugSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/, {
    message: "slug must be lowercase letters, digits, and hyphens (no leading/trailing hyphen)",
  });

export const ServiceCreateSchema = z
  .object({
    slug: ServiceSlugSchema,
    name: z.string().min(1).max(200),
    purpose: z.string().min(1).max(2000).openapi({
      description:
        "What this service does for its users, in the operator's words ('answers analysts' questions about Kolada KPIs').",
    }),
    audience: z.string().min(1).max(500).optional().openapi({
      description: "Who the service serves ('analysts', 'residents'). Optional free text.",
    }),
  })
  .openapi("ServiceCreate");
export type ServiceCreate = z.infer<typeof ServiceCreateSchema>;

export const ServiceUpdateSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    purpose: z.string().min(1).max(2000).optional(),
    /** Null clears the audience. */
    audience: z.string().min(1).max(500).nullable().optional(),
    /** Null clears the owner. */
    ownerUserId: z.uuid().nullable().optional(),
  })
  .openapi("ServiceUpdate");
export type ServiceUpdate = z.infer<typeof ServiceUpdateSchema>;

export const ServiceAttachCollectionSchema = z
  .object({
    collectionId: z.uuid(),
    role: z.enum(["primary", "supporting"]).optional().openapi({
      description:
        "Omit for 'supporting'. 'primary' replaces any current primary (a service has at most one).",
    }),
  })
  .openapi("ServiceAttachCollection");
export type ServiceAttachCollection = z.infer<typeof ServiceAttachCollectionSchema>;

export const ServiceDetachCollectionSchema = z
  .object({ collectionId: z.uuid() })
  .openapi("ServiceDetachCollection");
export type ServiceDetachCollection = z.infer<typeof ServiceDetachCollectionSchema>;

export const ServiceAttachChannelSchema = z
  .object({
    apiKeyId: z.uuid(),
    label: z.string().min(1).max(200).optional().openapi({
      description: "Operator-facing channel label. Omit to use the grant's name.",
    }),
    acceptUnrestricted: z.boolean().optional().openapi({
      description:
        "Required (true) to attach a grant with an UNRESTRICTED collection ceiling. Without it the attach is rejected — restrict the grant to the service's collections first, or approve its full reach explicitly.",
    }),
  })
  .openapi("ServiceAttachChannel");
export type ServiceAttachChannel = z.infer<typeof ServiceAttachChannelSchema>;

/**
 * The build wizard's one-shot declaration: name + purpose from the operator's
 * goal, the applied spaces as knowledge. Slug is derived (and deduped)
 * server-side; channels are attached separately by the expose step.
 */
export const ServiceCreateFromSetupSchema = z
  .object({
    name: z.string().min(1).max(200),
    purpose: z.string().min(1).max(2000),
    audience: z.string().min(1).max(500).optional(),
    collectionIds: z.array(z.uuid()).min(1).max(50),
  })
  .openapi("ServiceCreateFromSetup");
export type ServiceCreateFromSetup = z.infer<typeof ServiceCreateFromSetupSchema>;

export const ServiceDetachChannelSchema = z
  .object({ apiKeyId: z.uuid() })
  .openapi("ServiceDetachChannel");
export type ServiceDetachChannel = z.infer<typeof ServiceDetachChannelSchema>;

/**
 * Adopt a Stage-1 candidate as a persistent service: creates the service and
 * attaches the candidate grant as its first channel, with the grant's ceiling
 * as the service's knowledge. Composes the create/attach commands — nothing is
 * provisioned or re-created downstream.
 */
export const ServiceAdoptCandidateSchema = z
  .object({
    apiKeyId: z.uuid().openapi({ description: "The candidate grant to adopt." }),
    slug: ServiceSlugSchema,
    name: z.string().min(1).max(200),
    purpose: z.string().min(1).max(2000),
    audience: z.string().min(1).max(500).optional(),
    acceptUnrestricted: z.boolean().optional().openapi({
      description:
        "Required (true) when the candidate grant is unrestricted — the service is then created WITHOUT declared knowledge and the channel keeps its full reach until the grant is restricted.",
    }),
  })
  .openapi("ServiceAdoptCandidate");
export type ServiceAdoptCandidate = z.infer<typeof ServiceAdoptCandidateSchema>;
