import { z } from "@/lib/openapi/zod";
import { unsatisfiedCapabilityDependencies, type Capability } from "@/lib/mcp/tools/capabilities";
import { ProvisionTargetSchema } from "@/lib/schemas/provisioning";
import { SERVICE_PRESET_IDS } from "@/lib/services/preset-ids";
import { AUTHORITY_TIER_VALUES } from "@/lib/authority/tiers";
import { RUNTIME_POLICY_MODES } from "@/lib/runtime/policy-modes";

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
    purpose: z.string().min(1).max(2000).optional().openapi({
      description:
        "What this service does for its users, in the operator's words and the operator's language ('svarar på frågor om personalhandboken'). OMIT this field entirely when the purpose is unknown — never send placeholder text like 'no purpose', 'TBD', or 'unknown'; the UI has a proper localized empty state. Optional — surfaced as a recommendation, never a gate.",
    }),
    audience: z.string().min(1).max(500).optional().openapi({
      description: "Who the service serves ('analysts', 'residents'). Optional free text.",
    }),
    ownerUserId: z.uuid().optional().openapi({
      description: "The operator responsible for the service's outcome.",
    }),
    capabilities: ServiceCapabilitiesSchema.optional(),
    knowledgeTags: z
      .array(
        z
          .string()
          .min(1)
          .max(60)
          .regex(/^[a-z0-9][a-z0-9-]*$/),
      )
      .max(16)
      .nullable()
      .optional()
      .describe(
        "Content-tag slice (avgränsning) the service's channels are limited to. Omit/null/empty = no slice.",
      ),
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
    purpose: z.string().min(1).max(2000).optional().openapi({
      description:
        "What this service does, in the operator's language. Omit when unknown — never send placeholder text like 'no purpose'; the UI has a localized empty state.",
    }),
    audience: z.string().min(1).max(500).optional(),
    ownerUserId: z.uuid().optional(),
    capabilities: ServiceCapabilitiesSchema.optional(),
    preset: z.enum(SERVICE_PRESET_IDS).optional().openapi({
      description:
        "Start from a preset for a service that has nothing to configure (file analysis, audio transcription, open data). Sets the capabilities and the Inputs answer, and opens the builder on Destination. Ignored when `capabilities` is given explicitly.",
    }),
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
    name: z.string().trim().min(1).max(200).optional().openapi({
      description: "Name for a new knowledge space. Omit to use the service name.",
    }),
    collectionId: z.uuid().optional().openapi({
      description:
        "Reuse this existing knowledge space instead of creating a dedicated one (Advanced).",
    }),
  })
  .refine((input) => !(input.collectionId && input.name), {
    path: ["name"],
    message: "name cannot be provided when attaching an existing knowledge space",
  })
  .openapi("ServiceProvisionKnowledge");
export type ServiceProvisionKnowledge = z.infer<typeof ServiceProvisionKnowledgeSchema>;

/**
 * Publish the service: mint a dedicated least-privilege grant, persist intent
 * before any external call, then let the destination decide what happens
 * downstream. `direct_mcp` publishes the grant as a plain MCP channel (key +
 * endpoint, nothing provisioned); `integration` provisions a registry target
 * through its vendor adapter.
 */
export const ServicePublicationPresentationSchema = z.object({
  integrationLabel: z.string().min(1).max(200),
  destinationLabel: z.string().min(1).max(200),
  surfaceLabel: z.string().min(1).max(200).optional(),
});
export type ServicePublicationPresentation = z.infer<typeof ServicePublicationPresentationSchema>;

export const ServicePublishDestinationSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("direct_mcp").openapi({
      description:
        "Publish as a direct MCP channel: dedicated key + endpoint, nothing provisioned.",
    }),
  }),
  z.object({
    kind: z.literal("public_mcp").openapi({
      description:
        "Publish as an anonymous MCP channel: the runtime URL serves without any credential. " +
        "Gated on every attached knowledge space being classified public and on the service " +
        "declaring no session-intake capability (file workbench, audio, ingest).",
    }),
    acknowledgePublic: z.literal(true).openapi({
      description:
        "Distinct confirmation that ANYONE ON THE INTERNET can call this channel — no key, no login.",
    }),
  }),
  z.object({
    kind: z.literal("integration"),
    target: ProvisionTargetSchema,
    presentation: ServicePublicationPresentationSchema,
    allowTargetWithoutUserSurface: z.literal(true).optional().openapi({
      description:
        "Explicit advanced override for a destination without a direct end-user surface.",
    }),
  }),
]);
export type ServicePublishDestination = z.infer<typeof ServicePublishDestinationSchema>;

export const ServicePublishChannelSchema = z
  .object({
    destination: ServicePublishDestinationSchema,
    label: z.string().min(1).max(200).optional().openapi({
      description: "Operator-facing channel label. Omit to derive from the destination.",
    }),
    acknowledgeAccess: z.literal(true).openapi({
      description:
        "Confirmation of who reaches the service: for an integration target, user membership is controlled there, not by Ladan; for direct MCP, anyone holding the key.",
    }),
  })
  .superRefine((input, ctx) => {
    const destination = input.destination;
    if (
      destination.kind === "integration" &&
      destination.target.type === "eneo" &&
      destination.target.assistant === undefined &&
      destination.allowTargetWithoutUserSurface !== true
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["destination", "target", "assistant"],
        message:
          "an Eneo assistant is required unless allowTargetWithoutUserSurface is explicitly true",
      });
    }
  })
  .openapi("ServicePublishChannel");
export type ServicePublishChannel = z.infer<typeof ServicePublishChannelSchema>;

export const ServiceSetupStepSchema = z.enum(["inputs", "behavior", "destination", "review"]);
export type ServiceSetupStep = z.infer<typeof ServiceSetupStepSchema>;

/**
 * How content reaches the service, as the operator chose it in the Inputs step.
 * Several may be on at once. Persisted so a resumed draft reopens on the same
 * choices — the capabilities they toggle are the durable record, this is the
 * builder's memory of WHY they are on.
 */
export const ServiceInputChoiceSchema = z.enum([
  /** Files the caller attaches in the conversation. Nothing is retained. */
  "ephemeralFiles",
  /** A kunskapsyta Ladan owns and indexes. */
  "durableKnowledge",
  /** Datasets and table files, queried directly. */
  "datasets",
  /** Monitored feeds, e-services, and open data portals. */
  "externalSources",
]);
export type ServiceInputChoice = z.infer<typeof ServiceInputChoiceSchema>;

export const ServiceSetupStateSchema = z.object({
  step: ServiceSetupStepSchema,
  inputChoices: z.array(ServiceInputChoiceSchema).max(4).optional(),
  publicationDraft: z
    .object({
      destination: ServicePublishDestinationSchema,
      accessAcknowledgedAt: z.string().datetime().optional(),
      accessAcknowledgedBy: z.string().min(1).optional(),
    })
    .optional(),
});
export type ServiceSetupState = z.infer<typeof ServiceSetupStateSchema>;

export const ServiceSaveSetupStateSchema = ServiceSetupStateSchema;
export type ServiceSaveSetupState = z.infer<typeof ServiceSaveSetupStateSchema>;

export const ServiceSyncChannelSchema = z
  .object({ apiKeyId: z.uuid() })
  .openapi("ServiceSyncChannel");
export type ServiceSyncChannel = z.infer<typeof ServiceSyncChannelSchema>;

export const ServiceUnpublishChannelSchema = z
  .object({ apiKeyId: z.uuid() })
  .openapi("ServiceUnpublishChannel");
export type ServiceUnpublishChannel = z.infer<typeof ServiceUnpublishChannelSchema>;

export const ServiceRotateChannelSchema = z
  .object({ apiKeyId: z.uuid() })
  .openapi("ServiceRotateChannel");
export type ServiceRotateChannel = z.infer<typeof ServiceRotateChannelSchema>;

/**
 * Approve reach the upstream sweep found beyond the recorded destination —
 * the operator's "yes, that attachment is intended". Refs must be ids the
 * last sweep actually reported; approving reach nobody observed is a typo,
 * not a decision.
 */
export const ServiceAcknowledgeChannelReachSchema = z
  .object({
    apiKeyId: z.uuid(),
    refIds: z.array(z.string().min(1).max(200)).min(1).max(100).openapi({
      description:
        "Ids from the sweep's reported extra attachments (foreign space ids or duplicate server ids) to approve as intended reach.",
    }),
  })
  .openapi("ServiceAcknowledgeChannelReach");
export type ServiceAcknowledgeChannelReach = z.infer<typeof ServiceAcknowledgeChannelReachSchema>;

/**
 * The expert shortcut: one call composing draft → knowledge attach →
 * capabilities → direct-MCP publish, returning the show-once bearer + runtime
 * URL. The resulting object is a full service (resumable, auditable,
 * revocable) — this skips the builder's steps, never its gates.
 */
export const ServiceDirectCreateSchema = z
  .object({
    name: z.string().min(1).max(200),
    collectionIds: z.array(z.uuid()).max(50).openapi({
      description:
        "Existing knowledge spaces the service reaches. May be empty for corpus-free behavior (the publish gates still apply).",
    }),
    capabilities: ServiceCapabilitiesSchema.optional(),
    acknowledgeAccess: z.literal(true).openapi({
      description: "Confirmation that anyone holding the minted key reaches the service.",
    }),
  })
  .openapi("ServiceDirectCreate");
export type ServiceDirectCreate = z.infer<typeof ServiceDirectCreateSchema>;

/**
 * Read-only channel diagnosis — "why can't this bearer see collection X".
 * Resolves the ceiling exactly as the wire does, optionally narrowed for a
 * simulated end-user subject, and optionally identifies which channel a
 * presented bearer actually belongs to (the runtime endpoint deliberately
 * answers `invalid_token` for wrong-channel bearers, so the console is where
 * that distinction becomes visible).
 */
export const ServiceChannelDiagnoseSchema = z
  .object({
    apiKeyId: z.uuid(),
    subject: z
      .object({
        roles: z.array(z.string().min(1).max(120)).max(20),
        groups: z.array(z.string().min(1).max(120)).max(20),
      })
      .optional()
      .openapi({
        description:
          "Simulated end-user claims for the ABAC narrowing preview. Omit for the machine-to-machine view.",
      }),
    probeBearer: z.string().min(8).max(200).optional().openapi({
      description:
        "A bearer to identify: which grant/channel it belongs to (never validated here).",
    }),
  })
  .openapi("ServiceChannelDiagnose");
export type ServiceChannelDiagnose = z.infer<typeof ServiceChannelDiagnoseSchema>;

/**
 * Toggle REST intake on a direct-MCP channel: the channel's bearer becomes
 * valid on the push-ingestion REST surface, scoped to push sources feeding the
 * service's knowledge. The sanctioned path for surface changes on a
 * service-owned grant (the generic grant commands reject them).
 */
export const ServiceChannelRestIntakeSchema = z
  .object({
    apiKeyId: z.uuid(),
    enabled: z.boolean().openapi({
      description:
        "true: add the `rest` surface and scope the bearer to the service's push sources; false: remove the surface and clear the push-source assignments.",
    }),
    dataSourceIds: z.array(z.uuid()).max(100).optional().openapi({
      description:
        "Explicit push sources to assign (must feed the service's knowledge spaces). Omit to assign every push source feeding them.",
    }),
  })
  .openapi("ServiceChannelRestIntake");
export type ServiceChannelRestIntake = z.infer<typeof ServiceChannelRestIntakeSchema>;

export const ServiceUpdateSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    purpose: z.string().min(1).max(2000).nullable().optional().openapi({
      description:
        "What this service does, in the operator's language. Pass null to clear; never write placeholder text like 'no purpose' — the UI has a localized empty state.",
    }),
    /** Null clears the audience. */
    audience: z.string().min(1).max(500).nullable().optional(),
    /** Null clears the owner. */
    ownerUserId: z.uuid().nullable().optional(),
    capabilities: ServiceCapabilitiesSchema.optional(),
    knowledgeTags: z
      .array(
        z
          .string()
          .min(1)
          .max(60)
          .regex(/^[a-z0-9][a-z0-9-]*$/),
      )
      .max(16)
      .nullable()
      .optional()
      .describe(
        "Content-tag slice (avgränsning): restrict the service's retrieval to content carrying ANY of these approved vocabulary keys (document or owning source). Null/empty clears the slice; omit to leave unchanged. Propagated to every channel grant on save.",
      ),
  })
  .openapi("ServiceUpdate");
export type ServiceUpdate = z.infer<typeof ServiceUpdateSchema>;

/**
 * One model axis of the runtime policy. `pinned` requires `modelId`; the other
 * two modes forbid it, which keeps the wire shape unable to express the state
 * the DB check constraint rejects.
 */
const RuntimePolicyAxisSchema = z
  .object({
    mode: z.enum(RUNTIME_POLICY_MODES).openapi({
      description:
        "inherit: follow the deployment default (including when it changes). disabled: turn the feature off for this service — the tools needing the model are not emitted. pinned: use exactly `modelId`.",
    }),
    modelId: z.uuid().nullable().optional(),
  })
  .refine((axis) => (axis.mode === "pinned") === (axis.modelId != null), {
    message: "modelId is required for mode 'pinned' and must be absent otherwise",
  });

export const ServiceRuntimePolicySchema = z
  .object({
    completion: RuntimePolicyAxisSchema.optional().openapi({
      description:
        "Synthesis model for deep_retrieve / overview / deep_research and file qa+summarize.",
    }),
    transcription: RuntimePolicyAxisSchema.optional().openapi({
      description: "Speech-to-text model. Disabling it removes the audio tools from the surface.",
    }),
    groundedness: RuntimePolicyAxisSchema.optional().openapi({
      description:
        "Completion model that scores synthesized answers against their sources. Disabling it makes the synthesis tools run unscored.",
    }),
    rerank: RuntimePolicyAxisSchema.optional().openapi({
      description:
        "Reranker for search_knowledge (precise), deep_retrieve and overview. Inherit resolves to the deployment's default rerank model, if one is registered.",
    }),
    authorityFloor: z.enum(AUTHORITY_TIER_VALUES).nullable().optional().openapi({
      description:
        "Operator-fixed provenance floor: retrieval returns only content at or above this tier. A caller may RAISE it per query, never lower it. Null clears the floor.",
    }),
    noMix: z.boolean().optional().openapi({
      description: "Collapse a tier-spanning result set to its highest tier present.",
    }),
    groundednessSamplePercent: z.number().int().min(0).max(100).nullable().optional().openapi({
      description:
        "Percentage of synthesized answers that get groundedness-scored. Null inherits the default (every answer).",
    }),
    resultUi: z.boolean().nullable().optional().openapi({
      description:
        "Attach the interactive search-result cards (MCP Apps) to search_knowledge. Null inherits the default (off).",
    }),
  })
  .openapi("ServiceRuntimePolicy");
export type ServiceRuntimePolicyInput = z.infer<typeof ServiceRuntimePolicySchema>;
export const ServiceRuntimePolicyShape = ServiceRuntimePolicySchema.shape;

export const ServiceAttachCollectionSchema = z
  .object({ collectionId: z.uuid() })
  .openapi("ServiceAttachCollection");
export type ServiceAttachCollection = z.infer<typeof ServiceAttachCollectionSchema>;

export const ServiceDetachCollectionSchema = z
  .object({ collectionId: z.uuid() })
  .openapi("ServiceDetachCollection");
export type ServiceDetachCollection = z.infer<typeof ServiceDetachCollectionSchema>;

export const ServiceSetContentDefaultSchema = z
  .object({ collectionId: z.uuid() })
  .openapi("ServiceSetContentDefault");
export type ServiceSetContentDefault = z.infer<typeof ServiceSetContentDefaultSchema>;

export const ServiceAttachChannelSchema = z
  .object({
    apiKeyId: z.uuid(),
    mode: z.enum(["direct_mcp", "managed_integration"]).openapi({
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
 * How callers authenticate at a channel's runtime URL
 * (`/mcp/runtime/{channelRef}`). Set at publish from the destination choice:
 * a destination that brokers per-user SSO tokens gets `enterprise_oauth`, a
 * `public_mcp` destination gets `none` (anonymous surface — the channel's
 * grant exists only as the enforcement row supplying the ceiling), everything
 * else installs the channel's static bearer.
 */
export type ServiceChannelCredentialMode = "api_key" | "enterprise_oauth" | "none";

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
    // May be EMPTY: a service whose behavior works on what the caller brings
    // (an ephemeral file analysis) publishes with no knowledge space at all.
    collectionIds: z.array(z.uuid()).max(50),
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
