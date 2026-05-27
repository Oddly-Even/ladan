/**
 * Structured per-e-service metadata produced by the Open ePlatform crawler.
 *
 * Stored as `page.metadata` (jsonb) alongside `rawText`. The `provider`
 * discriminator lets the `search_eservices` tool refuse mixed-provider
 * collections — a Collection that mixes Open ePlatform pages with generic
 * web crawls would return half-empty records, so we error early instead.
 *
 * Field provenance — these mirror Open ePlatform's HTML attributes
 * (`data-flowtypeid`, `data-flowid`, `.icon-person`, `.icon-launch`, …) so
 * the parser is the only place they need to be mapped from HTML.
 */
import { z } from "zod";

export const OPEN_EPLATFORM_PROVIDER = "open_eplatform" as const;

export const OpenEplatformPageMetadataSchema = z.object({
  provider: z.literal(OPEN_EPLATFORM_PROVIDER),
  serviceName: z.string().min(1),
  description: z.string(),
  category: z.string().nullable(),
  requiresLogin: z.boolean(),
  isExternal: z.boolean(),
  /** Direct deep-link to start the service (login-gated or public). */
  serviceUrl: z.string().url().nullable(),
  /** Portal root (the URL the operator entered). Useful for the LLM to cite. */
  portalUrl: z.string().url(),
  /** Display name of the municipality. Copied from the source's parameterValues. */
  municipalityName: z.string().nullable(),
  /** Open ePlatform's internal flow id, kept for diagnostics/dedup. */
  upstreamFlowId: z.string().nullable(),
  /** Open ePlatform's internal overview id (from `/overview/{id}` URLs). */
  upstreamOverviewId: z.string().nullable(),
});

export type OpenEplatformPageMetadata = z.infer<typeof OpenEplatformPageMetadataSchema>;

export function isOpenEplatformMetadata(
  m: Record<string, unknown> | null | undefined,
): m is OpenEplatformPageMetadata {
  return !!m && m.provider === OPEN_EPLATFORM_PROVIDER;
}
