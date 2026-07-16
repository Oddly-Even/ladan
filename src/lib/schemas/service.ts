import { z } from "@/lib/openapi/zod";
import { unsatisfiedCapabilityDependencies, type Capability } from "@/lib/mcp/tools/capabilities";

export const SERVICE_CAPABILITIES = [
  "knowledge",
  "deep_retrieve",
  "overview",
  "deep_research",
  "introspection",
  "tabular",
  "file_workbench",
  "audio",
  "ingest",
  "feeds",
  "eservices",
  "dataportal",
] as const satisfies readonly Capability[];

const ServiceCapabilitiesSchema = z
  .array(z.enum(SERVICE_CAPABILITIES))
  .min(1)
  .max(SERVICE_CAPABILITIES.length)
  .superRefine((capabilities, ctx) => {
    for (const violation of unsatisfiedCapabilityDependencies(capabilities)) {
      ctx.addIssue({
        code: "custom",
        message: `${violation.capability} requires at least one of: ${violation.requiresAnyOf.join(", ")}`,
      });
    }
  });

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
    ownerUserId: z.uuid().optional().openapi({
      description: "The operator responsible for the service's outcome.",
    }),
    capabilities: ServiceCapabilitiesSchema.optional(),
  })
  .openapi("ServiceCreate");
export type ServiceCreate = z.infer<typeof ServiceCreateSchema>;

/**
 * The builder's first step: persist the service as a draft after Purpose is
 * valid. Slug is derived (and deduped) server-side; everything else — knowledge,
 * documents, behaviour, destination — is attached step by step and the builder
 * resumes from whatever is already persisted.
 */
export const ServiceCreateDraftSchema = z
  .object({
    name: z.string().min(1).max(200),
    purpose: z.string().min(1).max(2000),
    audience: z.string().min(1).max(500).optional(),
    ownerUserId: z.uuid().optional(),
    capabilities: ServiceCapabilitiesSchema.optional(),
  })
  .openapi("ServiceCreateDraft");
export type ServiceCreateDraft = z.infer<typeof ServiceCreateDraftSchema>;

/**
 * Give the service its knowledge: a dedicated, isolated space by default
 * (created and attached in one step), or — the Advanced choice — reuse of an
 * existing space.
 */
export const ServiceProvisionKnowledgeSchema = z
  .object({
    collectionId: z.uuid().optional().openapi({
      description:
        "Reuse this existing knowledge space instead of creating a dedicated one (Advanced).",
    }),
  })
  .openapi("ServiceProvisionKnowledge");
export type ServiceProvisionKnowledge = z.infer<typeof ServiceProvisionKnowledgeSchema>;

/**
 * Publish the service to an existing Eneo destination: mints a dedicated
 * least-privilege grant scoped to exactly the service's knowledge and
 * behaviour, persists the intent BEFORE contacting Eneo, then provisions.
 * `acknowledgeAccess` is required because Ladan cannot verify who is a member
 * of the destination space — that boundary is controlled in Eneo.
 */
export const ServicePublishChannelSchema = z
  .object({
    connectionId: z.uuid().openapi({ description: "The stored Eneo connection." }),
    spaceId: z.uuid().openapi({ description: "The existing Eneo space to publish into." }),
    spaceName: z.string().min(1).max(200).optional().openapi({
      description: "The space's display name, captured for the service page.",
    }),
    assistantId: z.uuid().optional().openapi({
      description: "The existing assistant to enable the tools on. Omit for space-level only.",
    }),
    assistantName: z.string().min(1).max(200).optional(),
    label: z.string().min(1).max(200).optional().openapi({
      description: "Operator-facing channel label. Omit to derive from the destination.",
    }),
    acknowledgeAccess: z.literal(true).openapi({
      description:
        "Confirmation that user membership at the destination is controlled in Eneo, not by Ladan.",
    }),
  })
  .openapi("ServicePublishChannel");
export type ServicePublishChannel = z.infer<typeof ServicePublishChannelSchema>;

export const ServiceRetryPublicationSchema = z
  .object({ apiKeyId: z.uuid() })
  .openapi("ServiceRetryPublication");
export type ServiceRetryPublication = z.infer<typeof ServiceRetryPublicationSchema>;

export const ServiceUnpublishChannelSchema = z
  .object({ apiKeyId: z.uuid() })
  .openapi("ServiceUnpublishChannel");
export type ServiceUnpublishChannel = z.infer<typeof ServiceUnpublishChannelSchema>;

export const ServiceUpdateSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    purpose: z.string().min(1).max(2000).optional(),
    /** Null clears the audience. */
    audience: z.string().min(1).max(500).nullable().optional(),
    /** Null clears the owner. */
    ownerUserId: z.uuid().nullable().optional(),
    capabilities: ServiceCapabilitiesSchema.optional(),
  })
  .openapi("ServiceUpdate");
export type ServiceUpdate = z.infer<typeof ServiceUpdateSchema>;

export const ServiceAttachCollectionSchema = z
  .object({ collectionId: z.uuid() })
  .openapi("ServiceAttachCollection");
export type ServiceAttachCollection = z.infer<typeof ServiceAttachCollectionSchema>;

export const ServiceDetachCollectionSchema = z
  .object({ collectionId: z.uuid() })
  .openapi("ServiceDetachCollection");
export type ServiceDetachCollection = z.infer<typeof ServiceDetachCollectionSchema>;

export const ServiceAttachChannelSchema = z
  .object({
    apiKeyId: z.uuid(),
    mode: z.enum(["direct_mcp", "managed_integration", "completion_chat"]).openapi({
      description:
        "How users are intended to reach the service. Stored explicitly so a failed managed publication is not mistaken for direct MCP.",
    }),
    label: z.string().min(1).max(200).optional().openapi({
      description: "Operator-facing channel label. Omit to use the grant's name.",
    }),
  })
  .openapi("ServiceAttachChannel");
export type ServiceAttachChannel = z.infer<typeof ServiceAttachChannelSchema>;
export type ServiceChannelMode = ServiceAttachChannel["mode"];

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
    capabilities: ServiceCapabilitiesSchema.optional(),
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
  })
  .openapi("ServiceAdoptCandidate");
export type ServiceAdoptCandidate = z.infer<typeof ServiceAdoptCandidateSchema>;
