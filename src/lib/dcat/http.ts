/**
 * Shared resolver for the `/dcat/{slug}/…` routes: load the endpoint, gate on
 * the DCAT opt-in (`mcp_server.dcat`) + the template's files provider, run
 * the endpoint's own auth (`resolveMcpServerForRequest` — same `none` /
 * `api_key` / `oauth` model as `/mcp/{slug}`), and hand back everything a
 * route needs to render.
 */
import { eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  apiKey,
  collection,
  dcatChange,
  instanceSettings,
  service,
  serviceChannel,
  serviceCollection,
} from "@/lib/db/schema";
import { loadConfig } from "@/lib/config";
import { httpStatusForCode } from "@/lib/auth/oauth/types";
import {
  narrowCollectionCeilingForSubject,
  resolveApiKey,
  resolveApiKeyGrant,
} from "@/lib/auth/api-keys";
import { resolveMcpServerForRequest } from "@/lib/mcp/mcp-servers";
import { getSystemMount } from "@/lib/mcp/system-mounts";
import { collectionFilesProvider } from "@/lib/dcat/files/collection-files";
import { managementFilesProvider } from "@/lib/dcat/files/management-files";
import type { CatalogContext } from "./catalog";
import type { FeedChange } from "./feed/publish";
import type { EndpointFilesProvider } from "./files/types";
import { dcatRoot } from "./iris";

export type DcatRequestContext = {
  serverId: string;
  slug: string;
  filesProvider: EndpointFilesProvider;
  /** Resolved parameter values, collection params clamped to the key ceiling. */
  params: Record<string, unknown>;
  /** Collection ids the endpoint's params reference (post-clamp). */
  collectionIds: string[];
  ctx: CatalogContext;
};

export type DcatResolution =
  | { ok: true; dcat: DcatRequestContext }
  | { ok: false; response: Response };

function notFound(): Response {
  return Response.json({ error: "not_found" }, { status: 404 });
}

/**
 * A service's DCAT surface. Returns null when no service with the slug has
 * DCAT enabled (the caller falls through to the mount/endpoint branches).
 *
 * Access follows the service's channels: anonymous requests are served only
 * when the service has a live public (`none`) channel — the same gate that
 * already guarantees public-only content sensitivity — otherwise the bearer
 * must BE one of the service's channel grants (the runtime tightening), with
 * its ceiling clamping the collection set.
 */
async function resolveServiceDcatRequest(
  slug: string,
  request: Request,
): Promise<DcatResolution | null> {
  const [svc] = await db
    .select({ id: service.id, slug: service.slug, dcat: service.dcat })
    .from(service)
    .where(eq(service.slug, slug))
    .limit(1);
  if (!svc?.dcat) return null;

  const [channels, declared] = await Promise.all([
    db
      .select({
        apiKeyId: serviceChannel.apiKeyId,
        credentialMode: serviceChannel.credentialMode,
        revokedAt: apiKey.revokedAt,
      })
      .from(serviceChannel)
      .innerJoin(apiKey, eq(apiKey.id, serviceChannel.apiKeyId))
      .where(eq(serviceChannel.serviceId, svc.id)),
    db
      .select({ collectionId: serviceCollection.collectionId })
      .from(serviceCollection)
      .where(eq(serviceCollection.serviceId, svc.id)),
  ]);
  const declaredIds = declared.map((row) => row.collectionId);
  const hasPublicChannel = channels.some(
    (c) => c.credentialMode === "none" && c.revokedAt === null,
  );

  const header = request.headers.get("authorization") ?? "";
  let collectionIds = declaredIds;
  if (!header.startsWith("Bearer ")) {
    if (!hasPublicChannel) {
      return {
        ok: false,
        response: Response.json(
          { error: "missing_bearer" },
          { status: 401, headers: { "WWW-Authenticate": "Bearer" } },
        ),
      };
    }
    // Anonymous harvest via the public channel: full declared set (its
    // publish gate already verified public-only sensitivity).
  } else {
    const token = header.slice("Bearer ".length).trim();
    const resolved = await resolveApiKey(token);
    const channelGrantIds = new Set(channels.map((c) => c.apiKeyId));
    if (!resolved || !channelGrantIds.has(resolved.apiKeyId)) {
      // Wrong-grant bearers get the same shape as garbage tokens — the
      // surface is no oracle for which services exist.
      return {
        ok: false,
        response: Response.json({ error: "invalid_token" }, { status: 401 }),
      };
    }
    const grant = await resolveApiKeyGrant(resolved.apiKeyId);
    const ceiling = grant
      ? (await narrowCollectionCeilingForSubject(grant, grant.ceiling, null)).collectionIds
      : [];
    collectionIds =
      ceiling === null ? declaredIds : declaredIds.filter((id) => ceiling.includes(id));
  }

  const config = loadConfig();
  return {
    ok: true,
    dcat: {
      serverId: svc.id,
      slug: svc.slug,
      filesProvider: collectionFilesProvider("collections"),
      params: { collections: collectionIds },
      collectionIds,
      ctx: {
        root: dcatRoot(config.PUBLIC_BASE_URL, svc.slug),
        baseUrl: config.PUBLIC_BASE_URL,
        config: svc.dcat,
      },
    },
  };
}

export async function resolveDcatRequest(slug: string, request: Request): Promise<DcatResolution> {
  // A SERVICE's DCAT surface: `/dcat/{serviceSlug}` over the declared
  // knowledge spaces. Services win over the system mount (mirrors the
  // mount-before-row precedence that /mcp/{slug} had).
  const serviceResolution = await resolveServiceDcatRequest(slug, request);
  if (serviceResolution) return serviceResolution;

  // The management system mount is the only remaining /dcat/{slug} surface
  // besides services: its DCAT config lives on
  // `instance_settings.management_dcat` (migration 0163) and its files
  // provider is code-registered. Same opt-in-before-auth gate — a non-DCAT
  // slug is indistinguishable from a missing one.
  const mount = getSystemMount(slug);
  if (!mount) return { ok: false, response: notFound() };
  const [settings] = await db
    .select({ dcat: instanceSettings.managementDcat })
    .from(instanceSettings)
    .limit(1);
  const dcatConfig = settings?.dcat ?? null;
  if (!dcatConfig) return { ok: false, response: notFound() };
  const filesProvider = mountFilesProvider(mount.slug);
  if (!filesProvider) return { ok: false, response: notFound() };

  const resolved = await resolveMcpServerForRequest(slug, request);
  if (!resolved.ok) {
    const status = httpStatusForCode(resolved.code);
    const headers: Record<string, string> = status === 401 ? { "WWW-Authenticate": "Bearer" } : {};
    return {
      ok: false,
      response: Response.json({ error: resolved.code }, { status, headers }),
    };
  }

  const config = loadConfig();
  return {
    ok: true,
    dcat: {
      serverId: mount.surfaceId,
      slug: mount.slug,
      filesProvider,
      params: {},
      // The mount's files are not collection-keyed — no feed events.
      collectionIds: [],
      ctx: {
        root: dcatRoot(config.PUBLIC_BASE_URL, mount.slug),
        baseUrl: config.PUBLIC_BASE_URL,
        config: dcatConfig,
      },
    },
  };
}

/** The code-registered files provider behind a system mount's DCAT surface. */
function mountFilesProvider(slug: string): EndpointFilesProvider | null {
  return slug === "management" ? managementFilesProvider : null;
}

/**
 * Load the endpoint's feed events: `dcat_change` rows for its collections,
 * paths prefixed with the collection slug so they match the files provider's
 * endpoint-relative paths.
 */
export async function loadFeedChanges(collectionIds: string[]): Promise<FeedChange[]> {
  if (collectionIds.length === 0) return [];
  const slugs = await db
    .select({ id: collection.id, slug: collection.slug })
    .from(collection)
    .where(inArray(collection.id, collectionIds));
  const slugById = new Map(slugs.map((c) => [c.id, c.slug]));
  const rows = await db
    .select({
      id: dcatChange.id,
      op: dcatChange.op,
      path: dcatChange.path,
      at: dcatChange.at,
      collectionId: dcatChange.collectionId,
    })
    .from(dcatChange)
    .where(inArray(dcatChange.collectionId, collectionIds));
  const changes: FeedChange[] = [];
  for (const row of rows) {
    const slug = slugById.get(row.collectionId);
    // Tombstones of a deleted collection: the slug is gone, so the dataset
    // IRI can't be reconstructed. Acceptable v1 gap (documented).
    if (!slug) continue;
    changes.push({ id: row.id, op: row.op, path: [slug, ...row.path], at: row.at });
  }
  return changes;
}

/** Shared 304 handling: ETag equality against If-None-Match. */
export function notModified(request: Request, etag: string): boolean {
  const inm = request.headers.get("if-none-match");
  return inm !== null && inm.split(",").some((v) => v.trim() === etag);
}
