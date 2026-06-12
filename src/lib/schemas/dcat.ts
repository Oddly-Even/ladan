import { z } from "zod";
import type { DcatEndpointConfig } from "@/lib/dcat/endpoint-config";

/**
 * Wire/storage schema for `mcp_server.dcat` — shared by the command layer,
 * the management MCP registry, and the OpenAPI output schemas. Mirrors
 * `DcatEndpointConfig` (the `satisfies` check keeps the two in lockstep).
 */
export const DcatEndpointConfigSchema = z.object({
  catalogTitle: z.string().min(1).describe("dcterms:title of the published dcat:Catalog."),
  catalogDescription: z
    .string()
    .min(1)
    .describe("dcterms:description of the published dcat:Catalog."),
  publisher: z.object({
    name: z.string().min(1).describe("foaf:name of the publishing organization."),
    type: z
      .string()
      .url()
      .describe(
        "EU NAL publisher-type IRI, e.g. http://purl.org/adms/publishertype/LocalAuthority.",
      ),
    iri: z
      .string()
      .url()
      .optional()
      .describe("Canonical organization IRI; defaults to {base}/dcat/{slug}#publisher."),
  }),
  distributionLicense: z
    .string()
    .url()
    .optional()
    .describe("License IRI applied to every distribution; omit for no license statement."),
}) satisfies z.ZodType<DcatEndpointConfig>;

/** Body of the `set_mcp_server_dcat` management op / web action. */
export const SetMcpServerDcatSchema = z.object({
  config: DcatEndpointConfigSchema.nullable().describe(
    "DCAT publishing config; null disables the /dcat surface.",
  ),
});
